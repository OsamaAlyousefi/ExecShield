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
  mode: "create" | "reschedule";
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
  }
};

export function getAgentToolDefinitions(): AgentToolDefinition[] {
  return Object.values(AGENT_TOOLS).map((tool) => tool.definition);
}
