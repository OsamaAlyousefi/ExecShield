import type { AssistantIntent } from "@/lib/ai/types";

export function normalizeAssistantIntent(value: Partial<AssistantIntent>, fallbackMessage: string): AssistantIntent {
  const record = value as Record<string, unknown>;
  const message = typeof record.message === "string" ? record.message.trim() : "";

  switch (value.type) {
    case "search_emails":
      return {
        type: "search_emails",
        query: typeof value.query === "string" && value.query.trim() ? value.query.trim() : fallbackMessage
      };
    case "summarize_selected_email":
      return { type: "summarize_selected_email" };
    case "summarize_email":
      return {
        type: "summarize_email",
        emailMessageId: typeof value.emailMessageId === "string" ? value.emailMessageId : undefined
      };
    case "draft_reply":
      return {
        type: "draft_reply",
        emailMessageId: typeof value.emailMessageId === "string" ? value.emailMessageId : undefined,
        instruction:
          typeof value.instruction === "string" && value.instruction.trim()
            ? value.instruction.trim()
            : fallbackMessage
      };
    case "compose_new_email":
      return {
        type: "compose_new_email",
        to: typeof value.to === "string" ? value.to : undefined,
        subject: typeof value.subject === "string" ? value.subject : undefined,
        instruction:
          typeof value.instruction === "string" && value.instruction.trim()
            ? value.instruction.trim()
            : fallbackMessage
      };
    case "clarification":
      return {
        type: "clarification",
        message: message || "Can you clarify which email or recipient you mean?"
      };
    case "calendar_not_available":
      return {
        type: "calendar_not_available",
        message: message || "Calendar integration is not enabled yet."
      };
    case "answer":
    default:
      return {
        type: "answer",
        message: message || "I am ready. Ask me to find emails, summarize a selected email, or draft a reply."
      };
  }
}
