export type LocalAssistantIntent =
  | "greeting"
  | "date_overview"
  | "attention_summary"
  | "email_search"
  | "email_reply"
  | "interview_reschedule"
  | "calendar_action"
  | "interview_search"
  | "meeting_search"
  | "latest_email"
  | "needs_attention"
  | "needs_reply"
  | "sender_search"
  | "summarize_selected"
  | "draft_selected_reply"
  | "unknown";

export type AssistantSearchRange =
  | "today"
  | "yesterday"
  | "tomorrow"
  | "this_week"
  | "last_7_days"
  | "last_30_days"
  | "this_month"
  | "all_synced";

export type RoutedLocalQuery = {
  intent: LocalAssistantIntent;
  range: AssistantSearchRange;
  senderQuery?: string;
};

export function parseAssistantDateRange(message: string): AssistantSearchRange {
  const text = message.toLowerCase();

  if (/\btoday\b|\bthis morning\b|\btonight\b/.test(text)) return "today";
  if (/\byesterday\b/.test(text)) return "yesterday";
  if (/\btomorrow\b/.test(text)) return "tomorrow";
  if (/\bthis\s+week\b/.test(text)) return "this_week";
  if (/\blast\s+(?:7|seven)\s+days\b|\blast\s+week\b/.test(text)) return "last_7_days";
  if (/\blast\s+(?:30|thirty)\s+days\b|\bpast\s+(?:30|thirty)\s+days\b|\blast\s+months?\b|\bpast\s+months?\b/.test(text)) {
    return "last_30_days";
  }
  if (/\bthis\s+month\b/.test(text)) return "this_month";

  return "all_synced";
}

export function routeLocalAssistantQuery(message: string): RoutedLocalQuery {
  const text = message.toLowerCase().trim();
  const range = parseAssistantDateRange(text);
  const normalizedGreeting = text.replace(/[!.?]+$/g, "");

  if (/^(hi|hello|hey|yo|good morning|good afternoon|good evening|how are you|how are you doing|how's it going|hows it going)$/.test(normalizedGreeting)) {
    return { intent: "greeting", range };
  }

  if (/(summari[sz]e this email|summari[sz]e selected email|what is this email about|what's this email about)/.test(text)) {
    return { intent: "summarize_selected", range };
  }

  if (/\b(postpone|reschedule|move|shift|delay|change)\b/.test(text) && /\b(interview|meeting|call|appointment|it)\b/.test(text)) {
    return { intent: "interview_reschedule", range: range === "all_synced" ? "last_30_days" : range };
  }

  if (/\b(calendar|event|book it|add it)\b/.test(text)) {
    return { intent: "calendar_action", range };
  }

  if (/(draft|write|prepare).{0,20}reply|reply to this email/.test(text)) {
    return { intent: "email_reply", range };
  }

  if (/(last|latest|most recent|newest) email/.test(text)) {
    return { intent: "latest_email", range };
  }

  if (
    range !== "all_synced" &&
    /\b(what do i have|what have i got|what's today|whats today|show my emails|show emails|emails today|inbox today|today's emails|todays emails)\b/.test(text)
  ) {
    return { intent: "date_overview", range };
  }

  if (/(emails?.*(need|should).{0,20}reply|what should i reply to|to respond|pending replies|need to respond)/.test(text)) {
    return { intent: "needs_reply", range };
  }

  if (/(what need(?:s|ed)? my attention|need(?:s|ed)? my attention|important emails|high-priority|high priority|find unread important)/.test(text)) {
    return { intent: "attention_summary", range };
  }

  if (/\b(interview|interviews|screening|assessment|shortlisted|shortlist|candidate|application update|recruiter|recruitment|hiring|talent acquisition|internship interview|job interview)\b/.test(text)) {
    return { intent: "interview_search", range: range === "all_synced" ? "last_30_days" : range };
  }

  if (/\b(meeting|meetings|call|appointment|scheduled|schedule|reschedule|availability|calendar invite|google meet|zoom meeting|teams meeting|anything scheduled)\b/.test(text)) {
    return { intent: "meeting_search", range: range === "all_synced" ? "today" : range };
  }

  const senderMatch = text.match(/(?:emails?|messages?)\s+from\s+(.+)$/) ?? text.match(/(?:find|show|search).{0,20}\sfrom\s+(.+)$/);
  if (senderMatch?.[1]?.trim()) {
    return {
      intent: "sender_search",
      range,
      senderQuery: senderMatch[1].replace(/[?.!]+$/g, "").trim()
    };
  }

  return { intent: "unknown", range };
}
