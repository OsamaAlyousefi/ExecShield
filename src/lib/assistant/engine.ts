import { getAIModelName, getAIProvider, getAIProviderName } from "@/lib/ai/provider";
import { AIProviderError } from "@/lib/ai/errors";
import { getErrorMessage } from "@/lib/api/errors";
import { recordAssistantFailure, recordAssistantSuccess } from "@/lib/assistant/diagnostics";
import { routeLocalAssistantQuery, type AssistantSearchRange } from "@/lib/assistant/query-router";
import {
  dateRangeLabel,
  findInterviewEmails,
  findMeetingEmails,
  type AssistantSearchResult
} from "@/lib/assistant/search-tools";
import {
  composeNewEmail,
  draftReply,
  emailSummaryLine,
  formatSearchResult,
  getAssistantInboxContext,
  getAttentionSummary,
  getEmailsInDateRange,
  getEmailContextById,
  getLatestEmail,
  getNeedsAttentionEmails,
  getNeedsReplyEmails,
  getSelectedEmailContext,
  getSyncedEmailHealth,
  logAssistantDateDebug,
  searchEmails,
  searchEmailsBySender,
  type AssistantEmailContext
} from "@/lib/assistant/tools";
import { getSendErrorMessage, sendGmailMessage } from "@/lib/gmail/send";
import { runAssistantAgent, type AgentRunResult } from "@/lib/assistant/agent";
import type { AgentCard, EmailDraftCard } from "@/lib/assistant/agent-tools";

export const ASSISTANT_ENGINE_SYSTEM_PROMPT = `You are ExecShield, a contextual Gmail inbox assistant.

You receive the current conversation state, selected email context, last referenced email, pending action, relevant inbox context, and the user message.

Return strict structured JSON only. No markdown. No code fences.

Allowed response/tool types:
- answer
- clarification
- search_emails
- summarize_email
- action_preview
- draft_reply
- calendar_not_available

Rules:
- Do not treat every user message as an inbox search. First classify the user's intent.
- Supported intents include attention_summary, email_search, email_reply, interview_reschedule, calendar_action, and unknown.
- If the user asks for a summary, search and summarize. If the user asks for an action, prepare the action.
- Use selectedEmailId or lastReferencedEmailId for short follow-ups such as "confirm", "reply", "reschedule it", "summarize it".
- Never send emails.
- Never send emails directly. Only return an action_preview with action "send_email" that requires confirmation.
- For sending emails, deleting emails, forwarding emails, or changing calendar events, always ask for confirmation before executing.
- Never create calendar events directly. If calendar is unavailable, return calendar_not_available or prepare the email draft first.
- If the target email is unclear, ask a clarification question.
- If multiple emails match, ask the user to choose.
- Do not invent email addresses, dates, times, or sender identities.
- Never claim an email is from today unless the received date is today.
- When the user uses relative dates like today, tomorrow, yesterday, or this week, convert them into exact date ranges before searching.
- Keep responses short and useful.`;

export type AssistantActionPreview = {
  type: "action_preview";
  action: "send_email" | "create_gmail_draft";
  title: string;
  summary: string;
  data: {
    to: string;
    subject: string;
    body: string;
    threadId?: string | null;
    emailMessageId?: string | null;
  };
  requiresConfirmation: true;
};

export type AssistantResponse =
  | { type: "answer"; message: string; clearPendingAction?: boolean }
  | {
      type: "search_results";
      message: string;
      results: Array<ReturnType<typeof formatSearchResult> | AssistantSearchResult>;
    }
  | AssistantActionPreview
  | {
      type: "clarification";
      message: string;
      options?: Array<{ label: string; emailMessageId: string }>;
    }
  | {
      type: "calendar_not_available";
      message: string;
    }
  | {
      type: "cards";
      message: string;
      cards: AgentCard[];
    };

export type AssistantSessionState = {
  selectedEmailId?: string | null;
  lastReferencedEmailId?: string | null;
  lastIntent?: string | null;
  pendingAction?: AssistantActionPreview | null;
  lastSearchResults?: Array<{
    emailMessageId: string;
    sender?: string;
    senderEmail?: string | null;
    subject?: string;
    snippet?: string | null;
    receivedAt?: string | null;
    reason?: string;
  }>;
};

export type AssistantEngineInput = {
  message: string;
  selectedEmailId?: string | null;
  sessionState?: AssistantSessionState | null;
  history?: Array<{ role: "user" | "assistant"; content: string }> | null;
};

function wantsLatest(query: string) {
  return /last email|latest email|most recent email|newest email/i.test(query);
}

function hasSensitiveTerms(message: string) {
  return /money|invoice|payment|password|security|legal|contract|confidential|verification|credential/i.test(
    message
  );
}

function rangePhrase(label: string) {
  if (label === "today" || label === "yesterday") return `for ${label}`;
  if (label === "all synced email") return "across synced email";
  return `in ${label}`;
}

function rangeNoEmailsMessage(range: AssistantSearchRange) {
  if (range === "today") return "You have synced emails, but none were received today.";
  if (range === "yesterday") return "You have synced emails, but none were received yesterday.";
  if (range === "tomorrow") return "You have synced emails, but none were received tomorrow.";
  if (range === "this_week") return "You have synced emails, but none were received this week.";
  return "Emails are synced, but none match this request.";
}

async function noMatchesMessage(input: {
  range: AssistantSearchRange;
  kind: "attention" | "overview" | "search";
}) {
  const health = await getSyncedEmailHealth(input.range);
  if (health.totalCount === 0) return "No synced emails were found for this account. Please sync Gmail again.";
  if (input.range !== "all_synced" && health.rangeCount === 0) return rangeNoEmailsMessage(input.range);
  if (input.kind === "attention") {
    if (input.range === "today") return "You have emails today, but none look urgent or action-required.";
    return `Emails were found ${rangePhrase(dateRangeLabel(input.range))}, but none look urgent or action-required.`;
  }
  if (input.kind === "overview") return rangeNoEmailsMessage(input.range);
  return "Emails are synced, but none match this request.";
}

function attentionResultsMessage(count: number, range: AssistantSearchRange) {
  const label = dateRangeLabel(range);
  return `I found ${count} email${count === 1 ? "" : "s"} needing attention ${rangePhrase(label)}.`;
}

function overviewResultsMessage(count: number, range: AssistantSearchRange) {
  const label = dateRangeLabel(range);
  return `You have ${count} synced email${count === 1 ? "" : "s"} ${rangePhrase(label)}.`;
}

function simpleGreetingResponse(message: string): AssistantResponse | null {
  const text = message.toLowerCase().trim().replace(/[!.?]+$/g, "");
  if (/^(hi|hello|hey|yo|good morning|good afternoon|good evening)$/.test(text)) {
    return {
      type: "answer",
      message: "Hi, I'm ready. Ask me to find emails, summarize a selected email, or prepare a Gmail draft."
    };
  }
  if (/^(how are you|how are you doing|how's it going|hows it going)$/.test(text)) {
    return {
      type: "answer",
      message: "I'm ready to help with your inbox. You can ask me to find emails, summarize a selected email, or draft a reply."
    };
  }
  return null;
}

function isRescheduleWorkflow(message: string) {
  return (
    /\b(postpone|reschedule|move|shift|delay|change)\b/i.test(message) &&
    /\b(meeting|interview|call|appointment|it)\b/i.test(message)
  );
}

function isConfirmReplyRequest(message: string) {
  return /\b(confirm|confirm it|confirm this|confirm reply|confirm availability|confirm attendance|confirm the interview|confirm the meeting)\b/i.test(
    message
  );
}

function isShortConfirmCommand(message: string) {
  return /^(confirm|confirm it|confirm this|yes confirm)$/i.test(message.trim());
}

function isPendingActionCommand(message: string) {
  return /^(yes|do it|send it|send|send reply|send email|confirm|confirm it|confirm send|create it|create draft|create the draft)$/i.test(
    message.trim()
  );
}

function isShortReplyCommand(message: string) {
  return /^(reply|draft reply|reply to it|draft a reply)$/i.test(message.trim());
}

function targetKindFromMessage(message: string): "interview" | "meeting" | "conference" | "generic" {
  if (/\binterview\b/i.test(message)) return "interview";
  if (/\bmeeting|call|appointment\b/i.test(message)) return "meeting";
  if (/\bconference\b/i.test(message)) return "conference";
  return "generic";
}

function textForWorkflow(email: AssistantEmailContext) {
  return [
    email.sender,
    email.senderEmail,
    email.subject,
    email.snippet,
    email.bodyText,
    email.summary,
    email.label
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function isWorkflowEmail(email: AssistantEmailContext, targetPerson?: string | null) {
  const text = textForWorkflow(email);
  const target = targetPerson?.toLowerCase().trim();
  const senderText = `${email.sender ?? ""} ${email.senderEmail ?? ""}`.toLowerCase();
  const hasWorkflowTerm =
    /interview|meeting|call|appointment|schedule|reschedule|availability|calendar|invite|google meet|zoom meeting|teams meeting/.test(
      text
    );
  return target ? hasWorkflowTerm && senderText.includes(target) : hasWorkflowTerm;
}

function parseWorkflowRequest(message: string) {
  const workflowType: "interview" | "meeting" = /\binterview\b/i.test(message) ? "interview" : "meeting";
  const targetMatch =
    message.match(/\b(?:meeting|interview|call|appointment)\s+with\s+(.+?)\s+(?:to|on|at|for)\b/i) ??
    message.match(/\bwith\s+(.+?)\s+(?:to|on|at|for)\b/i);
  const toMatch =
    message.match(/\b(?:postpone|reschedule|move|shift|delay|change)\b.+?\bto\s+([A-Za-z0-9,:\s/.-]+?)(?:\.|,|$|\s+if\b|\s+and\b)/i) ??
    message.match(/\b(?:to|for|at)\s+([A-Za-z0-9,:\s/.-]+?)(?:\.|,|$|\s+if\b|\s+and\b)/i);
  const timeMatch = message.match(/\b(?:at\s+)?(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.))\b/i);
  const rawDate =
    toMatch?.[1]?.replace(/\bat\s+\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)\b/i, "").trim() ||
    null;
  const requestedTime = timeMatch?.[1]?.replace(/\./g, "").toUpperCase() ?? null;

  return {
    targetPerson: targetMatch?.[1]?.replace(/[?.!,]+$/g, "").trim() || null,
    requestedDate: rawDate,
    requestedTime,
    conditionIfAvailable: /\bif\s+(?:he|she|they|the recipient|.+?)\s+is\s+available\b|\bif\s+.+?\s+works\b/i.test(message),
    wantsCalendarBooking: /calendar|book it|add it|create.*event/i.test(message),
    type: workflowType
  };
}

function friendlyName(email: AssistantEmailContext) {
  return email.sender || email.senderEmail || "the sender";
}

function firstName(value: string) {
  return value.split(/\s+/)[0]?.replace(/[^a-z0-9'-]/gi, "") || value;
}

function extractDateTimePhrase(email: AssistantEmailContext) {
  const text = [email.subject, email.snippet, email.bodyText, email.summary]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ");
  const patterns = [
    /\b(tomorrow\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:AM|PM|am|pm))\b/,
    /\b(today\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:AM|PM|am|pm))\b/,
    /\b(\d{1,2}\s+[A-Za-z]+\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:AM|PM|am|pm))\b/,
    /\b([A-Za-z]+\s+\d{1,2}\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:AM|PM|am|pm))\b/,
    /\b(\d{1,2}(?::\d{2})?\s*(?:AM|PM|am|pm))\b/
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1].replace(/\bam\b/i, "AM").replace(/\bpm\b/i, "PM");
  }
  return null;
}

function generateConfirmationReply(
  email: AssistantEmailContext,
  targetKind: "interview" | "meeting" | "conference" | "generic"
) {
  const emailText = textForWorkflow(email);
  const inferredKind =
    targetKind !== "generic"
      ? targetKind
      : /\binterview\b/.test(emailText)
        ? "interview"
        : /\bmeeting|call|appointment\b/.test(emailText)
          ? "meeting"
          : "generic";
  const kindText = inferredKind === "generic" ? "this" : `the ${inferredKind}`;
  const dateTime = extractDateTimePhrase(email);
  const name = firstName(email.sender || email.senderEmail || "there");
  const availabilityLine = dateTime
    ? `Thank you for the update. I confirm my availability for ${kindText} ${dateTime}.`
    : `Thank you for the update. I confirm my availability for ${kindText}.`;

  return {
    to: email.senderEmail || "",
    subject: /^re:/i.test(email.subject ?? "") ? email.subject ?? "Re:" : `Re: ${email.subject ?? "Confirmation"}`,
    body: [`Hi ${name},`, "", availabilityLine, "", "Best regards,", "Osama"].join("\n"),
    threadId: email.gmailThreadId,
    emailMessageId: email.id
  };
}

function buildRescheduleDraft(
  email: AssistantEmailContext,
  requestedDate: string | null,
  requestedTime: string | null,
  type: "interview" | "meeting"
) {
  const requestedSlot = [requestedDate, requestedTime ? `at ${requestedTime}` : null].filter(Boolean).join(" ");
  const slotText = requestedSlot || "the proposed new time";
  const name = firstName(email.sender || email.senderEmail || "there");
  const item = type === "interview" ? "interview" : "meeting";
  const thanks = type === "interview" ? "Thank you for the interview confirmation." : "Thank you for the meeting update.";

  return {
    to: email.senderEmail || "",
    subject: /^re:/i.test(email.subject ?? "") ? email.subject ?? "Re:" : `Re: ${email.subject ?? "Meeting"}`,
    body: [
      `Hi ${name},`,
      "",
      thanks,
      `Would it be possible to postpone the ${item} to ${slotText}?`,
      "If that time works for you, please let me know.",
      "",
      "Best regards,",
      "Osama"
    ].join("\n"),
    threadId: email.gmailThreadId,
    emailMessageId: email.id
  };
}

async function getSessionWorkflowEmails(sessionState: AssistantSessionState | null | undefined) {
  const ids = sessionState?.lastSearchResults?.map((result) => result.emailMessageId).filter(Boolean) ?? [];
  const uniqueIds = [...new Set(ids)].slice(0, 8);
  const emails = await Promise.all(uniqueIds.map((id) => getEmailContextById(id)));
  return emails.filter((email): email is AssistantEmailContext => Boolean(email));
}

async function findWorkflowEmail(
  message: string,
  selectedEmailId?: string | null,
  sessionState?: AssistantSessionState | null
) {
  const parsed = parseWorkflowRequest(message);
  const selected = await getSelectedEmailContext(selectedEmailId);
  if (selected && isWorkflowEmail(selected, parsed.targetPerson)) {
    return { parsed, email: selected, options: [] as AssistantEmailContext[] };
  }

  const previousMatches = (await getSessionWorkflowEmails(sessionState)).filter((email) =>
    isWorkflowEmail(email, parsed.targetPerson)
  );
  if (previousMatches.length > 0) {
    const target = parsed.targetPerson?.toLowerCase().trim();
    const targetMatches = target
      ? previousMatches.filter((email) => textForWorkflow(email).includes(target))
      : previousMatches;
    if (targetMatches.length === 1) return { parsed, email: targetMatches[0], options: [] as AssistantEmailContext[] };
    if (targetMatches.length > 1) return { parsed, email: null, options: targetMatches };
  }

  const matches = parsed.targetPerson
    ? await searchEmailsBySender(parsed.targetPerson, { range: "last_30_days" })
    : await searchEmails({ query: `${parsed.type} schedule availability`, range: "last_30_days" });
  const workflowMatches = matches.filter((email) => isWorkflowEmail(email, parsed.targetPerson));

  if (workflowMatches.length === 1) return { parsed, email: workflowMatches[0], options: [] as AssistantEmailContext[] };
  if (workflowMatches.length > 1) return { parsed, email: null, options: workflowMatches };
  return { parsed, email: null, options: [] as AssistantEmailContext[] };
}

async function handleRescheduleWorkflow(input: AssistantEngineInput): Promise<AssistantResponse | null> {
  const { message, selectedEmailId, sessionState } = input;
  if (!isRescheduleWorkflow(message)) return null;

  const { parsed, email, options } = await findWorkflowEmail(message, selectedEmailId, sessionState);
  if (options.length > 1) {
    return {
      type: "clarification",
      message: `I found multiple possible ${parsed.type} emails. Which one do you want me to reply to?`,
      options: options.map((option) => ({
        label: emailSummaryLine(option),
        emailMessageId: option.id
      }))
    };
  }

  if (!email) {
    return {
      type: "clarification",
      message: parsed.targetPerson
        ? `I could not find a clear ${parsed.type} email from ${parsed.targetPerson}. Do you want me to search all ${parsed.type} emails from the last 30 days?`
        : `I found no clear ${parsed.type} email. Do you want me to search all ${parsed.type} emails from the last 30 days?`
    };
  }

  if (!email.senderEmail) {
    return {
      type: "clarification",
      message: "I found the email, but the recipient address is unclear. Select a thread with a sender email address."
    };
  }

  const draft = buildRescheduleDraft(email, parsed.requestedDate, parsed.requestedTime, parsed.type);
  const calendarNote =
    parsed.wantsCalendarBooking || parsed.conditionIfAvailable
      ? process.env.ENABLE_CALENDAR === "true"
        ? "I can draft the reschedule email now. Once they confirm availability, the next step would be to create the calendar event as a separate confirmed action."
        : "Calendar integration is not enabled yet. I can draft the reschedule email now. Once they confirm availability, the next step would be to create the calendar event."
      : "I can prepare the reschedule email draft now.";

  return {
    type: "action_preview",
    action: "send_email",
    title: "Reschedule Draft Preview",
    summary: [
      `I found the ${parsed.type} email from ${friendlyName(email)}.`,
      `I prepared a reply asking to postpone it to ${[parsed.requestedDate, parsed.requestedTime ? `at ${parsed.requestedTime}` : null].filter(Boolean).join(" ") || "the requested time"}.`,
      calendarNote
    ].join(" "),
    data: draft,
    requiresConfirmation: true
  };
}

async function handleContextualAction(input: AssistantEngineInput): Promise<AssistantResponse | null> {
  const { message, selectedEmailId, sessionState } = input;

  if (isPendingActionCommand(message)) {
    if (!sessionState?.pendingAction) {
      return { type: "clarification", message: "What action would you like me to prepare?" };
    }
    try {
      await sendGmailMessage(sessionState.pendingAction.data);
      return { type: "answer", message: "Email sent.", clearPendingAction: true };
    } catch (error) {
      return { type: "answer", message: getSendErrorMessage(error) };
    }
  }

  if (isShortReplyCommand(message)) {
    const contextEmailId =
      selectedEmailId || sessionState?.selectedEmailId || sessionState?.lastReferencedEmailId || null;
    const email = contextEmailId ? await getEmailContextById(contextEmailId) : null;
    if (!email) return { type: "clarification", message: "Which email should I reply to?" };
    const draft = await draftReply(email, message);
    return {
      type: "action_preview",
      action: "send_email",
      title: "Draft Preview",
      summary: `I prepared a reply draft for ${friendlyName(email)}.`,
      data: draft,
      requiresConfirmation: true
    };
  }

  if (!isConfirmReplyRequest(message)) return null;

  const targetKind = targetKindFromMessage(message);
  const contextEmailId =
    selectedEmailId || sessionState?.selectedEmailId || sessionState?.lastReferencedEmailId || null;
  let email = contextEmailId ? await getEmailContextById(contextEmailId) : null;

  if (!email && targetKind !== "generic") {
    const results =
      targetKind === "interview"
        ? await findInterviewEmails({ range: "last_30_days", limit: 5 })
        : await findMeetingEmails({ range: "last_30_days", limit: 5 });

    if (results.length === 1) {
      email = await getEmailContextById(results[0].emailMessageId);
    } else if (results.length > 1) {
      return {
        type: "clarification",
        message: `I found multiple possible ${targetKind} emails. Which one should I confirm?`,
        options: results.map((result) => ({
          label: `${result.sender} - ${result.subject}`,
          emailMessageId: result.emailMessageId
        }))
      };
    }
  }

  if (!email) {
    return {
      type: "clarification",
      message: isShortConfirmCommand(message)
        ? "Which email do you want me to confirm?"
        : `I could not find a clear ${targetKind === "generic" ? "" : `${targetKind} `}email to confirm. Select the email or tell me which one to use.`
    };
  }

  if (!email.senderEmail) {
    return {
      type: "clarification",
      message: "I found the email, but the recipient address is unclear. Select a thread with a sender email address."
    };
  }

  const draft = generateConfirmationReply(email, targetKind);
  return {
    type: "action_preview",
    action: "send_email",
    title: "Confirmation Draft Preview",
    summary: `I found the ${targetKind === "generic" ? "email" : `${targetKind} email`} from ${friendlyName(email)}. I prepared a confirmation draft.`,
    data: draft,
    requiresConfirmation: true
  };
}

async function localFallback(message: string, selectedEmailId?: string | null): Promise<AssistantResponse | null> {
  const selected = await getSelectedEmailContext(selectedEmailId);
  const routed = routeLocalAssistantQuery(message);
  if (/who are you/i.test(message)) {
    return {
      type: "answer",
      message: "I'm ExecShield, your inbox assistant. I help summarize emails, find messages, and prepare Gmail drafts."
    };
  }
  if (/what need(?:s|ed)? my attention|need(?:s|ed)? my attention|urgent|high priority/i.test(message)) {
    await logAssistantDateDebug({ message, range: routed.range, queryKind: "attention_summary_fallback" });
    const matches = await getAttentionSummary({ range: routed.range });
    return {
      type: matches.length > 0 ? "search_results" : "answer",
      message:
        matches.length > 0
          ? attentionResultsMessage(matches.length, routed.range)
          : await noMatchesMessage({ range: routed.range, kind: "attention" }),
      results: matches.slice(0, 5).map(formatSearchResult)
    };
  }
  if (/summari[sz]e this email|summary of this email/i.test(message)) {
    if (!selected) return { type: "clarification", message: "Select an email first, or tell me which email to summarize." };
    return {
      type: "answer",
      message: selected.summary || selected.snippet || selected.bodyText?.slice(0, 600) || "No summary is available."
    };
  }
  if (/latest|last email|find|search/i.test(message)) {
    const context = await getAssistantInboxContext(selectedEmailId);
    const latest = /latest|last email/i.test(message)
      ? context.latestEmails.slice(0, 1).map((email) => ({
          emailMessageId: email.id,
          sender: email.sender || email.senderEmail || "Unknown sender",
          senderEmail: email.senderEmail,
          subject: email.subject || "(No subject)",
          summary: email.summary || "",
          receivedAt: email.receivedAt ?? null,
          label: email.label ?? null
        }))
      : (await searchEmails({ query: message })).map(formatSearchResult);
    return {
      type: "search_results",
      message:
        latest.length === 1 && /latest|last email/i.test(message)
          ? `Your latest email is from ${latest[0].sender}.`
          : latest.length > 0
            ? `I found ${latest.length} matching email${latest.length === 1 ? "" : "s"}.`
            : await noMatchesMessage({ range: routed.range, kind: "search" }),
      results: latest
    };
  }
  return null;
}

async function runDeterministicTool(input: AssistantEngineInput): Promise<AssistantResponse | null> {
  const routed = routeLocalAssistantQuery(input.message);

  switch (routed.intent) {
    case "greeting":
      return simpleGreetingResponse(input.message);
    case "date_overview": {
      await logAssistantDateDebug({ message: input.message, range: routed.range, queryKind: "date_overview" });
      const matches = await getEmailsInDateRange({ range: routed.range, limit: 10 });
      return {
        type: matches.length > 0 ? "search_results" : "answer",
        message:
          matches.length > 0
            ? overviewResultsMessage(matches.length, routed.range)
            : await noMatchesMessage({ range: routed.range, kind: "overview" }),
        results: matches.map(formatSearchResult)
      };
    }
    case "attention_summary": {
      await logAssistantDateDebug({ message: input.message, range: routed.range, queryKind: "attention_summary" });
      const matches = await getNeedsAttentionEmails({ range: routed.range });
      return {
        type: matches.length > 0 ? "search_results" : "answer",
        message:
          matches.length > 0
            ? attentionResultsMessage(matches.length, routed.range)
            : await noMatchesMessage({ range: routed.range, kind: "attention" }),
        results: matches.map(formatSearchResult)
      };
    }
    case "email_reply":
    case "draft_selected_reply": {
      const selected = await getSelectedEmailContext(input.selectedEmailId);
      if (!selected) return { type: "clarification", message: "Select an email first, then I can draft a reply." };
      const draft = await draftReply(selected, input.message);
      return {
        type: "action_preview",
        action: "send_email",
        title: "Draft Preview",
        summary: "Draft reply prepared.",
        data: draft,
        requiresConfirmation: true
      };
    }
    case "interview_reschedule": {
      const workflow = await handleRescheduleWorkflow(input);
      return workflow;
    }
    case "calendar_action":
      return process.env.ENABLE_CALENDAR === "true"
        ? null
        : {
            type: "calendar_not_available",
            message:
              "Calendar integration is not connected yet. I can prepare the email draft, but I cannot add calendar events yet."
          };
    case "email_search": {
      const matches = await searchEmails({ query: input.message, range: routed.range });
      return {
        type: matches.length > 0 ? "search_results" : "answer",
        message:
          matches.length > 0
            ? `I found ${matches.length} matching email${matches.length === 1 ? "" : "s"} ${rangePhrase(dateRangeLabel(routed.range))}.`
            : await noMatchesMessage({ range: routed.range, kind: "search" }),
        results: matches.map(formatSearchResult)
      };
    }
    case "interview_search": {
      const matches = await findInterviewEmails({ range: routed.range, limit: 5 });
      return {
        type: matches.length > 0 ? "search_results" : "answer",
        message:
          matches.length > 0
            ? `I found ${matches.length} possible interview-related email${matches.length === 1 ? "" : "s"} ${rangePhrase(dateRangeLabel(routed.range))}:`
            : `I could not find clear interview-related emails ${rangePhrase(dateRangeLabel(routed.range))}.`,
        results: matches
      };
    }
    case "meeting_search": {
      const matches = await findMeetingEmails({ range: routed.range, limit: 5 });
      return {
        type: matches.length > 0 ? "search_results" : "answer",
        message:
          matches.length > 0
            ? `I found ${matches.length} clear meeting-related email${matches.length === 1 ? "" : "s"} ${rangePhrase(dateRangeLabel(routed.range))}:`
            : `I could not find clear meeting-related emails ${rangePhrase(dateRangeLabel(routed.range))}.`,
        results: matches
      };
    }
    case "latest_email": {
      const latest = await getLatestEmail();
      return {
        type: latest ? "search_results" : "answer",
        message: latest
          ? `Your latest synced email is from ${latest.sender || latest.senderEmail || "Unknown sender"}: "${latest.subject || "(No subject)"}".`
          : "I could not find any synced emails yet.",
        results: latest ? [formatSearchResult(latest)] : []
      };
    }
    case "needs_attention": {
      const matches = await getNeedsAttentionEmails({ range: routed.range });
      return {
        type: matches.length > 0 ? "search_results" : "answer",
        message:
          matches.length > 0
            ? attentionResultsMessage(matches.length, routed.range)
            : await noMatchesMessage({ range: routed.range, kind: "attention" }),
        results: matches.map(formatSearchResult)
      };
    }
    case "needs_reply": {
      const matches = await getNeedsReplyEmails({ range: routed.range });
      return {
        type: matches.length > 0 ? "search_results" : "answer",
        message:
          matches.length > 0
            ? `I found ${matches.length} email${matches.length === 1 ? "" : "s"} you may need to reply to.`
            : "I do not see any synced emails that clearly need a reply.",
        results: matches.map(formatSearchResult)
      };
    }
    case "sender_search": {
      const sender = routed.senderQuery ?? "";
      const matches = await searchEmailsBySender(sender, { range: routed.range });
      return {
        type: matches.length > 0 ? "search_results" : "answer",
        message:
          matches.length > 0
            ? `I found ${matches.length} synced email${matches.length === 1 ? "" : "s"} from ${sender}.`
            : `I could not find synced emails from ${sender}.`,
        results: matches.map(formatSearchResult)
      };
    }
    case "summarize_selected": {
      const selected = await getSelectedEmailContext(input.selectedEmailId);
      return selected
        ? {
            type: "answer",
            message: selected.summary || selected.snippet || selected.bodyText?.slice(0, 600) || "No summary is available."
          }
        : { type: "clarification", message: "Select an email first, or tell me which email you want summarized." };
    }
    case "unknown":
      return null;
  }
  return null;
}

async function runModelTool(input: AssistantEngineInput): Promise<AssistantResponse> {
  const providerName = getAIProviderName();
  const modelName = getAIModelName();
  console.info("[assistant-engine] Assistant provider:", providerName);
  console.info("[assistant-engine] Assistant model:", modelName);

  const context = await getAssistantInboxContext(input.selectedEmailId);
  const selected = await getSelectedEmailContext(input.selectedEmailId);
  const lastReferenced = await getEmailContextById(input.sessionState?.lastReferencedEmailId);
  const provider = getAIProvider();

  let intent;
  try {
    intent = await provider.routeAssistantIntent({
      message: input.message,
      context: {
        systemPrompt: ASSISTANT_ENGINE_SYSTEM_PROMPT,
        state: input.sessionState ?? {},
        selectedEmail: selected,
        lastReferencedEmail: lastReferenced,
        inbox: context
      }
    });
    await recordAssistantSuccess();
  } catch (error) {
    await recordAssistantFailure(error);
    const fallback = await localFallback(input.message, input.selectedEmailId);
    if (fallback) return fallback;
    return {
      type: "answer",
      message: "I could not complete that assistant request. Try selecting an email or asking for a specific action."
    };
  }

  switch (intent.type) {
    case "answer":
      return { type: "answer", message: intent.message };

    case "search_emails": {
      const query = intent.query || input.message;
      const searchRange = routeLocalAssistantQuery(query).range;
      const matches = wantsLatest(query)
        ? context.latestEmails.slice(0, 1).map((email) => ({
            id: email.id,
            gmailThreadId: "",
            rfcMessageId: null,
            referencesHeader: null,
            sender: email.sender,
            senderEmail: email.senderEmail,
            subject: email.subject,
            snippet: email.summary,
            bodyText: null,
            summary: email.summary,
            label: email.label,
            action: email.action,
            priority: email.priority,
            receivedAt: email.receivedAt
          }))
        : await searchEmails({ query, range: searchRange });
      return {
        type: "search_results",
        message:
          matches.length === 1 && wantsLatest(query)
            ? `Your latest email is from ${matches[0].sender || matches[0].senderEmail || "Unknown sender"}.`
            : matches.length > 0
              ? `I found ${matches.length} matching email${matches.length === 1 ? "" : "s"}.`
              : await noMatchesMessage({ range: searchRange, kind: "search" }),
        results: matches.map(formatSearchResult)
      };
    }

    case "summarize_selected_email":
      return selected
        ? {
            type: "answer",
            message:
              selected.summary ||
              selected.snippet ||
              selected.bodyText?.slice(0, 600) ||
              "No summary is available for this email yet."
          }
        : { type: "clarification", message: "Select an email first, or tell me which email to summarize." };

    case "summarize_email": {
      const email = (await getEmailContextById(intent.emailMessageId)) ?? selected ?? lastReferenced;
      return email
        ? {
            type: "answer",
            message:
              email.summary ||
              email.snippet ||
              email.bodyText?.slice(0, 600) ||
              "No summary is available for this email yet."
          }
        : { type: "clarification", message: "Which email should I summarize?" };
    }

    case "draft_reply": {
      let email = await getEmailContextById(intent.emailMessageId);
      if (!email) email = selected ?? lastReferenced;
      if (!email && intent.instruction) {
        const matches = await searchEmails({ query: intent.instruction });
        if (matches.length === 1) email = matches[0];
        if (matches.length > 1) {
          return {
            type: "clarification",
            message: "I found multiple matching emails. Which one should I reply to?",
            options: matches.map((match) => ({
              label: emailSummaryLine(match),
              emailMessageId: match.id
            }))
          };
        }
      }
      if (!email) return { type: "clarification", message: "Which email should I reply to?" };
      const draft = await draftReply(email, intent.instruction || input.message);
      return {
        type: "action_preview",
        action: "send_email",
        title: "Draft Preview",
        summary: hasSensitiveTerms(input.message)
          ? "Draft reply prepared. Sensitive terms were mentioned, so verify before creating the draft."
          : "Draft reply prepared.",
        data: draft,
        requiresConfirmation: true
      };
    }

    case "compose_new_email":
      if (!intent.to?.trim()) {
        return {
          type: "clarification",
          message: "Who should I address this email to? Please provide the recipient email address."
        };
      }
      {
        const draft = await composeNewEmail({
          instruction: intent.instruction,
          to: intent.to,
          subject: intent.subject
        });
        return {
          type: "action_preview",
          action: "send_email",
          title: "Draft Preview",
          summary: "New email draft prepared.",
          data: {
            to: draft.to || intent.to,
            subject: draft.subject,
            body: draft.body
          },
          requiresConfirmation: true
        };
      }

    case "clarification":
      return { type: "clarification", message: intent.message };

    case "calendar_not_available":
      return { type: "calendar_not_available", message: intent.message };
  }
}

/** Fast, safe execution of an action the user already previewed and confirmed. */
async function handlePendingConfirmation(input: AssistantEngineInput): Promise<AssistantResponse | null> {
  if (!isPendingActionCommand(input.message)) return null;
  const pending = input.sessionState?.pendingAction;
  if (!pending || pending.action !== "send_email") return null;
  try {
    await sendGmailMessage(pending.data);
    return { type: "answer", message: "Email sent.", clearPendingAction: true };
  } catch (error) {
    return { type: "answer", message: getSendErrorMessage(error) };
  }
}

/** Maps the agent loop's structured output into a UI-compatible response. */
function mapAgentResult(result: AgentRunResult): AssistantResponse {
  const emailDrafts = result.cards.filter(
    (card): card is EmailDraftCard => card.type === "email_draft"
  );
  const hasCalendar = result.cards.some((card) => card.type === "calendar_event");

  // Calendar involved, or several proposals in one turn (e.g. the reschedule
  // workflow's email + event) -> unified multi-card response.
  if (hasCalendar || result.cards.length > 1) {
    return { type: "cards", message: result.message, cards: result.cards };
  }

  // A single email draft keeps the original action_preview send flow.
  const emailDraft = emailDrafts[0];
  if (emailDraft) {
    return {
      type: "action_preview",
      action: "send_email",
      title: emailDraft.title,
      summary: result.message || emailDraft.summary,
      data: emailDraft.data,
      requiresConfirmation: true
    };
  }

  if (result.searchResults.length > 0) {
    return { type: "search_results", message: result.message, results: result.searchResults };
  }
  return { type: "answer", message: result.message };
}

/** Deterministic, model-light degradation path used only if the agent errors. */
async function runLegacyFallback(input: AssistantEngineInput): Promise<AssistantResponse> {
  const contextualAction = await handleContextualAction(input);
  if (contextualAction) return contextualAction;

  const workflow = await handleRescheduleWorkflow(input);
  if (workflow) return workflow;

  const deterministic = await runDeterministicTool(input);
  if (deterministic) return deterministic;

  return runModelTool(input);
}

export async function runAssistantEngine(input: AssistantEngineInput): Promise<AssistantResponse> {
  const confirmation = await handlePendingConfirmation(input);
  if (confirmation) return confirmation;

  try {
    const result = await runAssistantAgent({
      message: input.message,
      selectedEmailId: input.selectedEmailId,
      session: input.sessionState ?? null,
      history: input.history ?? null
    });
    await recordAssistantSuccess();
    return mapAgentResult(result);
  } catch (error) {
    await recordAssistantFailure(error);
    console.error("[assistant-engine] agent failed:", getErrorMessage(error, "Agent error."));
    // Hard provider/config errors (bad key, no credits, unavailable model) are
    // not recoverable by heuristics — surface them clearly instead of guessing.
    if (error instanceof AIProviderError) {
      return { type: "answer", message: error.message };
    }
    return runLegacyFallback(input);
  }
}
