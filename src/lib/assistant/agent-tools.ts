import { prisma } from "@/lib/db/prisma";
import type { AgentToolDefinition } from "@/lib/ai/types";
import type { AssistantSearchRange } from "@/lib/assistant/query-router";
import {
  formatSearchResult,
  getEmailContextById,
  getEmailsInDateRange,
  getLatestEmail,
  getNeedsAttentionEmails,
  getNeedsReplyEmails,
  searchEmails,
  searchEmailsBySender,
  type AssistantEmailContext
} from "@/lib/assistant/tools";
import {
  getAssistantTimezone,
  getDateRangeBounds,
  getSpecificDayBounds
} from "@/lib/assistant/search-tools";
import { getCalendarErrorMessage, getCalendarEvents } from "@/lib/calendar/calendar";

// ---------------------------------------------------------------------------
// Tool registry: the single source of truth for what the agent can do.
// Each tool pairs a JSON-schema `definition` (sent to the model) with a typed
// `handler` (executed on the backend). Read tools return data that is fed back
// into the loop; "proposal" tools (draft_email, calendar actions) return a UI
// `card` that gates any real-world action behind explicit user confirmation.
// ---------------------------------------------------------------------------

export type EmailDraftCard = {
  type: "email_draft";
  title: string;
  summary: string;
  data: {
    to: string;
    subject: string;
    body: string;
    threadId?: string | null;
    emailMessageId?: string | null;
  };
};

export type CalendarEventCard = {
  type: "calendar_event";
  mode: "create" | "reschedule" | "delete";
  title: string;
  summary: string;
  data: {
    summary: string;
    startDateTime: string;
    endDateTime: string | null;
    attendees: string[];
    timezone: string;
    description: string | null;
    eventId: string | null;
    /** Optional email draft to send alongside the calendar change. */
    relatedEmailMessageId: string | null;
  };
};

export type AgentCard = EmailDraftCard | CalendarEventCard;

export type AgentSearchResult = ReturnType<typeof formatSearchResult>;

export type ToolRunResult = {
  /** Value serialized back to the model as the tool result. */
  modelResult: unknown;
  /** Optional confirmation card surfaced to the UI. */
  card?: AgentCard;
  /** Optional search results to render as clickable cards in the UI. */
  searchResults?: AgentSearchResult[];
};

export type AgentToolContext = {
  selectedEmailId: string | null;
};

export type AgentTool = {
  definition: AgentToolDefinition;
  /** Whether the tool proposes a real-world action (renders a confirmation card). */
  requiresConfirmation: boolean;
  handler: (rawArgs: string, ctx: AgentToolContext) => Promise<ToolRunResult>;
};

const SEARCH_RANGES: AssistantSearchRange[] = [
  "today",
  "yesterday",
  "tomorrow",
  "this_week",
  "last_7_days",
  "last_30_days",
  "this_month",
  "all_synced"
];

export const CATEGORIZE_LABELS = [
  "To respond",
  "Decision needed",
  "Delegate",
  "FYI",
  "Low priority",
  "Notification",
  "Meeting update",
  "Follow up",
  "Risk flagged",
  "Task"
] as const;

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw || "{}");
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asRange(value: unknown): AssistantSearchRange | undefined {
  return typeof value === "string" && (SEARCH_RANGES as string[]).includes(value)
    ? (value as AssistantSearchRange)
    : undefined;
}

/** Compact email shape returned to the model (token-efficient, ids preserved). */
function toModelEmail(email: AssistantEmailContext) {
  return {
    emailMessageId: email.id,
    sender: email.sender || email.senderEmail || "Unknown sender",
    senderEmail: email.senderEmail,
    subject: email.subject || "(No subject)",
    summary: (email.summary || email.snippet || "").slice(0, 240),
    receivedAt: email.receivedAt,
    label: email.label
  };
}

export const AGENT_TOOLS: Record<string, AgentTool> = {
  search_emails: {
    requiresConfirmation: false,
    definition: {
      type: "function",
      function: {
        name: "search_emails",
        description:
          "Search the user's synced Gmail messages by keywords, sender name, sender email, or subject. Use this to find a specific email before drafting a reply or summarizing.",
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Keywords, sender name/email, or subject terms to search for."
            },
            range: {
              type: "string",
              enum: SEARCH_RANGES,
              description: "Optional date range filter. Convert relative dates before calling."
            }
          },
          required: ["query"]
        }
      }
    },
    handler: async (rawArgs) => {
      const args = parseArgs(rawArgs);
      const query = asString(args.query) ?? "";
      const range = asRange(args.range);
      if (!query) {
        return { modelResult: { error: "query is required to search emails." } };
      }
      // Try sender-oriented search first when the query looks like a person/address,
      // then fall back to general keyword search.
      const looksLikeSender = /@/.test(query) || query.split(/\s+/).length <= 2;
      const matches = looksLikeSender
        ? (await searchEmailsBySender(query, { range })).concat(
            await searchEmails({ query, range })
          )
        : await searchEmails({ query, range });

      const unique = new Map<string, AssistantEmailContext>();
      for (const email of matches) if (!unique.has(email.id)) unique.set(email.id, email);
      const top = [...unique.values()].slice(0, 5);

      return {
        modelResult: {
          count: top.length,
          emails: top.map(toModelEmail)
        },
        searchResults: top.map(formatSearchResult)
      };
    }
  },

  list_emails: {
    requiresConfirmation: false,
    definition: {
      type: "function",
      function: {
        name: "list_emails",
        description:
          "List inbox emails by category. Use 'needs_attention' for urgent/important, 'needs_reply' for emails awaiting a response, 'latest' for the single most recent email, or 'recent' for a date-bounded overview.",
        parameters: {
          type: "object",
          properties: {
            filter: {
              type: "string",
              enum: ["needs_attention", "needs_reply", "latest", "recent"],
              description: "Which category of emails to list."
            },
            range: {
              type: "string",
              enum: SEARCH_RANGES,
              description: "Optional date range filter (e.g. today, this_week)."
            },
            limit: { type: "number", description: "Max emails to return (default 5)." }
          },
          required: ["filter"]
        }
      }
    },
    handler: async (rawArgs) => {
      const args = parseArgs(rawArgs);
      const filter = asString(args.filter) ?? "recent";
      const range = asRange(args.range);
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 10) : 5;

      let emails: AssistantEmailContext[] = [];
      if (filter === "needs_attention") emails = await getNeedsAttentionEmails({ range });
      else if (filter === "needs_reply") emails = await getNeedsReplyEmails({ range });
      else if (filter === "latest") {
        const latest = await getLatestEmail();
        emails = latest ? [latest] : [];
      } else emails = await getEmailsInDateRange({ range: range ?? "all_synced", limit });

      const top = emails.slice(0, limit);
      return {
        modelResult: { filter, count: top.length, emails: top.map(toModelEmail) },
        searchResults: top.map(formatSearchResult)
      };
    }
  },

  get_email: {
    requiresConfirmation: false,
    definition: {
      type: "function",
      function: {
        name: "get_email",
        description:
          "Read the full details of one email (sender, recipient address, subject, summary, and body). Call this before drafting a reply so you know the recipient and context. Omit emailMessageId to read the currently selected email.",
        parameters: {
          type: "object",
          properties: {
            emailMessageId: {
              type: "string",
              description: "The email id. If omitted, the currently selected email is used."
            }
          }
        }
      }
    },
    handler: async (rawArgs, ctx) => {
      const args = parseArgs(rawArgs);
      const id = asString(args.emailMessageId) ?? ctx.selectedEmailId;
      const email = await getEmailContextById(id);
      if (!email) {
        return {
          modelResult: {
            error: "No email found. Ask the user to select an email or search for one first."
          }
        };
      }
      return {
        modelResult: {
          emailMessageId: email.id,
          sender: email.sender,
          senderEmail: email.senderEmail,
          subject: email.subject,
          receivedAt: email.receivedAt,
          label: email.label,
          summary: email.summary,
          threadId: email.gmailThreadId,
          body: (email.bodyText || email.snippet || "").slice(0, 4000)
        }
      };
    }
  },

  categorize_email: {
    requiresConfirmation: false,
    definition: {
      type: "function",
      function: {
        name: "categorize_email",
        description: "Change the category label of an email in the inbox.",
        parameters: {
          type: "object",
          properties: {
            emailMessageId: { type: "string", description: "The email id to relabel." },
            label: {
              type: "string",
              enum: CATEGORIZE_LABELS as unknown as string[],
              description: "The new category label."
            }
          },
          required: ["emailMessageId", "label"]
        }
      }
    },
    handler: async (rawArgs, ctx) => {
      const args = parseArgs(rawArgs);
      const id = asString(args.emailMessageId) ?? ctx.selectedEmailId;
      const label = asString(args.label);
      if (!id) return { modelResult: { error: "emailMessageId is required." } };
      if (!label || !(CATEGORIZE_LABELS as readonly string[]).includes(label)) {
        return { modelResult: { error: `label must be one of: ${CATEGORIZE_LABELS.join(", ")}` } };
      }
      const triage = await prisma.emailTriage.findUnique({ where: { emailMessageId: id } });
      if (!triage) {
        return {
          modelResult: { error: "This email has not been triaged yet, so it cannot be relabeled." }
        };
      }
      await prisma.emailTriage.update({
        where: { emailMessageId: id },
        data: { primaryLabel: label }
      });
      return { modelResult: { ok: true, emailMessageId: id, label } };
    }
  },

  draft_email: {
    requiresConfirmation: true,
    definition: {
      type: "function",
      function: {
        name: "draft_email",
        description:
          "Prepare an email draft for the user to review. This does NOT send. The user reviews the draft in an editable card and clicks Send. Use this for replies and for delegating tasks. Write the full body yourself; do not invent recipient addresses.",
        parameters: {
          type: "object",
          properties: {
            to: { type: "string", description: "Recipient email address." },
            subject: { type: "string", description: "Email subject." },
            body: { type: "string", description: "The full email body, written and ready to send." },
            emailMessageId: {
              type: "string",
              description: "If this is a reply, the id of the email being replied to (threads the reply)."
            }
          },
          required: ["to", "subject", "body"]
        }
      }
    },
    handler: async (rawArgs, ctx) => {
      const args = parseArgs(rawArgs);
      const to = asString(args.to);
      const subject = asString(args.subject);
      const body = asString(args.body);
      const emailMessageId = asString(args.emailMessageId) ?? ctx.selectedEmailId;

      if (!to) {
        return {
          modelResult: {
            error:
              "Recipient address is missing. Use get_email/search_emails to find it, or ask the user. Do not invent an address."
          }
        };
      }
      if (!body) return { modelResult: { error: "body is required." } };

      const source = emailMessageId ? await getEmailContextById(emailMessageId) : null;
      const finalSubject =
        subject || (source?.subject ? `Re: ${source.subject.replace(/^re:\s*/i, "")}` : "(No subject)");

      const card: EmailDraftCard = {
        type: "email_draft",
        title: source ? "Reply Draft" : "Email Draft",
        summary: `Draft ready for ${to}. Review and click Send.`,
        data: {
          to,
          subject: finalSubject,
          body,
          threadId: source?.gmailThreadId ?? null,
          emailMessageId: source?.id ?? null
        }
      };

      return {
        modelResult: {
          status: "draft_prepared",
          note: "The draft is shown to the user for review and confirmation. It has NOT been sent."
        },
        card
      };
    }
  },

  get_calendar_events: {
    requiresConfirmation: false,
    definition: {
      type: "function",
      function: {
        name: "get_calendar_events",
        description:
          "Read the user's Google Calendar to answer questions about their schedule, meetings, interviews, appointments, or availability. This is the source of truth for what is scheduled — prefer it over email search for such questions. Use 'range' for relative days, or 'date' for a specific day. Defaults to today.",
        parameters: {
          type: "object",
          properties: {
            range: {
              type: "string",
              enum: ["today", "tomorrow", "this_week", "this_month"],
              description: "Relative day or range to read."
            },
            date: {
              type: "string",
              description: "A specific day as YYYY-MM-DD. Overrides range when provided."
            }
          }
        }
      }
    },
    handler: async (rawArgs) => {
      const args = parseArgs(rawArgs);
      const dateStr = asString(args.date);
      const range = asRange(args.range);

      const specific = dateStr ? getSpecificDayBounds(dateStr) : null;
      const ranged: { start?: Date; end?: Date } = range ? getDateRangeBounds(range) : {};
      const today: { start?: Date; end?: Date } = getDateRangeBounds("today");

      const timeMin = specific?.start ?? ranged.start ?? today.start ?? new Date();
      const timeMax =
        specific?.end ?? ranged.end ?? new Date(timeMin.getTime() + 31 * 24 * 60 * 60 * 1000);

      try {
        const events = await getCalendarEvents({ timeMin, timeMax });
        return {
          modelResult: {
            count: events.length,
            rangeStart: timeMin.toISOString(),
            rangeEnd: timeMax.toISOString(),
            events: events.map((event) => ({
              eventId: event.id,
              summary: event.summary,
              when: event.startText,
              start: event.start,
              end: event.end,
              attendees: event.attendees,
              location: event.location,
              meetingLink: event.hangoutLink
            }))
          }
        };
      } catch (error) {
        return { modelResult: { error: getCalendarErrorMessage(error) } };
      }
    }
  },

  create_calendar_event: {
    requiresConfirmation: true,
    definition: {
      type: "function",
      function: {
        name: "create_calendar_event",
        description:
          "Propose a NEW Google Calendar event for the user to confirm. A Google Meet video link is automatically attached to every created event. This does NOT create the event — it shows a confirmation card, and the event is created only after the user clicks Confirm. Provide the start as local date-time 'YYYY-MM-DDTHH:MM:SS' (the user's timezone is applied automatically). Never invent a time the user did not give.",
        parameters: {
          type: "object",
          properties: {
            summary: { type: "string", description: "Event title." },
            startDateTime: {
              type: "string",
              description: "Start as local YYYY-MM-DDTHH:MM:SS."
            },
            endDateTime: {
              type: "string",
              description: "Optional end as local YYYY-MM-DDTHH:MM:SS. Defaults to one hour after start."
            },
            attendees: {
              type: "array",
              items: { type: "string" },
              description: "Optional attendee email addresses."
            },
            description: { type: "string", description: "Optional notes/agenda for the event." }
          },
          required: ["summary", "startDateTime"]
        }
      }
    },
    handler: async (rawArgs) => {
      const args = parseArgs(rawArgs);
      const summary = asString(args.summary);
      const startDateTime = asString(args.startDateTime);
      if (!summary) return { modelResult: { error: "summary (event title) is required." } };
      if (!startDateTime) {
        return { modelResult: { error: "startDateTime is required as YYYY-MM-DDTHH:MM:SS." } };
      }
      const attendees = Array.isArray(args.attendees)
        ? args.attendees.filter((a): a is string => typeof a === "string" && a.includes("@"))
        : [];

      const card: CalendarEventCard = {
        type: "calendar_event",
        mode: "create",
        title: "New Calendar Event",
        summary: `Create "${summary}" on your calendar (a Google Meet link is added). Review and confirm.`,
        data: {
          summary,
          startDateTime,
          endDateTime: asString(args.endDateTime),
          attendees,
          timezone: getAssistantTimezone(),
          description: asString(args.description),
          eventId: null,
          relatedEmailMessageId: null
        }
      };
      return {
        modelResult: {
          status: "event_proposed",
          note: "Shown to the user for confirmation. It has NOT been created yet."
        },
        card
      };
    }
  },

  reschedule_calendar_event: {
    requiresConfirmation: true,
    definition: {
      type: "function",
      function: {
        name: "reschedule_calendar_event",
        description:
          "Propose moving an EXISTING calendar event to a new time for the user to confirm. First call get_calendar_events to obtain the eventId. This does NOT change anything — it shows a confirmation card, and the change happens only after the user clicks Confirm. Provide the new start as local 'YYYY-MM-DDTHH:MM:SS'.",
        parameters: {
          type: "object",
          properties: {
            eventId: {
              type: "string",
              description: "The id of the event to move (from get_calendar_events)."
            },
            summary: {
              type: "string",
              description: "The event title, for display on the confirmation card."
            },
            newStartDateTime: {
              type: "string",
              description: "New start as local YYYY-MM-DDTHH:MM:SS."
            },
            newEndDateTime: {
              type: "string",
              description: "Optional new end as local YYYY-MM-DDTHH:MM:SS."
            }
          },
          required: ["eventId", "newStartDateTime"]
        }
      }
    },
    handler: async (rawArgs) => {
      const args = parseArgs(rawArgs);
      const eventId = asString(args.eventId);
      const newStartDateTime = asString(args.newStartDateTime);
      if (!eventId) {
        return {
          modelResult: { error: "eventId is required. Call get_calendar_events first to find it." }
        };
      }
      if (!newStartDateTime) {
        return { modelResult: { error: "newStartDateTime is required as YYYY-MM-DDTHH:MM:SS." } };
      }
      const summary = asString(args.summary) || "Calendar event";

      const card: CalendarEventCard = {
        type: "calendar_event",
        mode: "reschedule",
        title: "Reschedule Event",
        summary: `Move "${summary}" to a new time. Review and confirm.`,
        data: {
          summary,
          startDateTime: newStartDateTime,
          endDateTime: asString(args.newEndDateTime),
          attendees: [],
          timezone: getAssistantTimezone(),
          description: null,
          eventId,
          relatedEmailMessageId: null
        }
      };
      return {
        modelResult: {
          status: "reschedule_proposed",
          note: "Shown to the user for confirmation. It has NOT been changed yet."
        },
        card
      };
    }
  },

  delete_calendar_event: {
    requiresConfirmation: true,
    definition: {
      type: "function",
      function: {
        name: "delete_calendar_event",
        description:
          "Propose DELETING an existing calendar event for the user to confirm. First call get_calendar_events to obtain the eventId. This does NOT delete anything — it shows a confirmation card, and the event is removed only after the user clicks Confirm.",
        parameters: {
          type: "object",
          properties: {
            eventId: {
              type: "string",
              description: "The id of the event to delete (from get_calendar_events)."
            },
            summary: {
              type: "string",
              description: "The event title, for display on the confirmation card."
            },
            startDateTime: {
              type: "string",
              description: "Optional: the event's current start (YYYY-MM-DDTHH:MM:SS) for display."
            }
          },
          required: ["eventId"]
        }
      }
    },
    handler: async (rawArgs) => {
      const args = parseArgs(rawArgs);
      const eventId = asString(args.eventId);
      if (!eventId) {
        return {
          modelResult: { error: "eventId is required. Call get_calendar_events first to find it." }
        };
      }
      const summary = asString(args.summary) || "Calendar event";

      const card: CalendarEventCard = {
        type: "calendar_event",
        mode: "delete",
        title: "Delete Event",
        summary: `Remove "${summary}" from your calendar. Review and confirm.`,
        data: {
          summary,
          startDateTime: asString(args.startDateTime) || "",
          endDateTime: null,
          attendees: [],
          timezone: getAssistantTimezone(),
          description: null,
          eventId,
          relatedEmailMessageId: null
        }
      };
      return {
        modelResult: {
          status: "delete_proposed",
          note: "Shown to the user for confirmation. It has NOT been deleted yet."
        },
        card
      };
    }
  }
};

export function getAgentToolDefinitions(): AgentToolDefinition[] {
  return Object.values(AGENT_TOOLS).map((tool) => tool.definition);
}
