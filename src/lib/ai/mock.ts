import type {
  AIProvider,
  AssistantIntent,
  AssistantIntentInput,
  ComposeEmailInput,
  ComposeEmailResult,
  DraftReplyInput,
  ReplyVariant,
  TriageEmailInput,
  TriageEmailResult
} from "@/lib/ai/types";

type FollowUp = TriageEmailResult["followUp"];

function textFor(email: TriageEmailInput) {
  return `${email.sender ?? ""} ${email.subject ?? ""} ${email.snippet ?? ""} ${
    email.bodyText ?? ""
  }`.toLowerCase();
}

function includesAny(text: string, terms: string[]) {
  return terms.some((term) => text.includes(term));
}

function resultFor(email: TriageEmailInput): TriageEmailResult {
  const text = textFor(email);
  const sender = (email.sender ?? "").toLowerCase();
  const labels = new Set<string>();
  let bucket: TriageEmailResult["bucket"] = "fyi";
  let priority = 30;
  let summary = email.subject?.slice(0, 80) || "Inbox update";
  let action = "Review if needed";
  let riskLevel: TriageEmailResult["riskLevel"] = "low";
  let riskReason = "No obvious risk signals.";
  const riskSignals: string[] = [];
  const tasks: string[] = [];
  const followUp: FollowUp = { needed: false, suggestedDateText: null, reason: null };

  const notificationSender =
    /no-?reply|noreply|notification|alerts?|security|linkedin|indeed|google|bank/.test(
      sender
    );
  const meeting = includesAny(text, [
    "meeting",
    "interview",
    "conference",
    "availability",
    "available",
    "schedule",
    "calendar",
    "call"
  ]);
  const paymentOrSecurity = includesAny(text, [
    "invoice",
    "payment",
    "password",
    "security",
    "verification",
    "verify",
    "credential",
    "login"
  ]);
  const asksResponse = text.includes("?") || /please confirm|can you confirm|let me know/.test(text);

  if (notificationSender) {
    labels.add("Notification");
    labels.add("Low priority");
    bucket = "can_wait";
    priority = 25;
    action = "Review if relevant";
    summary = email.subject || "Automated notification";
  }

  if (meeting) {
    labels.add("Meeting update");
    labels.add("To respond");
    bucket = "decide_now";
    priority = 78;
    action = "Confirm availability";
    summary = email.subject || "Meeting update";
  }

  if (paymentOrSecurity) {
    labels.add(notificationSender ? "Notification" : "Decision needed");
    bucket = notificationSender ? "can_wait" : "decide_now";
    priority = notificationSender ? Math.max(priority, 55) : 82;
    riskLevel = "medium";
    riskReason = "Payment or security terms detected.";
    riskSignals.push("security/payment language");
    action = notificationSender ? "Verify if needed" : "Verify before acting";
    summary = email.subject || "Security or payment notice";
  }

  if (asksResponse) {
    labels.add("To respond");
    bucket = "decide_now";
    priority = Math.max(priority, 72);
    action = "Reply or confirm";
    followUp.needed = true;
    followUp.reason = "Sender appears to expect a response.";
  }

  if (labels.size === 0) {
    labels.add("FYI");
    bucket = "fyi";
    priority = 35;
    action = "Read when free";
  }

  if (email.hasAttachments) {
    riskSignals.push("attachment");
    if (riskLevel === "low") riskLevel = "medium";
  }

  if (riskLevel !== "low") labels.add("Risk flagged");

  const order = [
    "Decision needed",
    "To respond",
    "Meeting update",
    "Risk flagged",
    "Delegate",
    "Follow up",
    "Task",
    "Notification",
    "FYI",
    "Low priority"
  ];
  const primaryLabel = order.find((label) => labels.has(label)) ?? "FYI";
  labels.delete(primaryLabel);

  return {
    id: email.id,
    priority,
    bucket,
    primaryLabel,
    secondaryLabels: [...labels],
    summary: summary.split(/\s+/).slice(0, 10).join(" "),
    action: action.split(/\s+/).slice(0, 8).join(" "),
    delegateTo: null,
    priorityReason:
      priority >= 70
        ? "Message appears to require attention."
        : "Likely informational or automated.",
    riskLevel,
    riskReason,
    riskSignals,
    tasks,
    followUp
  };
}

export class MockProvider implements AIProvider {
  async triageEmails(input: TriageEmailInput[]): Promise<TriageEmailResult[]> {
    return input.map(resultFor);
  }

  async draftReplies(input: DraftReplyInput): Promise<ReplyVariant[]> {
    if (input.instruction) {
      return [
        {
          label: "Instruction-based reply",
          body: `Thanks for your message. ${input.instruction.trim()}`
        }
      ];
    }

    const risky = input.riskLevel === "medium" || input.riskLevel === "high";
    if (risky) {
      return [
        {
          label: "Verify first",
          body: "Thanks. I will verify the details before taking any action."
        },
        {
          label: "Acknowledge",
          body: "Thanks for flagging this. I will review and follow up if needed."
        }
      ];
    }

    return [
      {
        label: "Quick acknowledge",
        body: "Thanks for sharing. I will review this and get back to you shortly."
      },
      {
        label: "Delegate",
        body: "Thanks. I am looping in the right team to review and follow up."
      }
    ];
  }

  async composeEmail(input: ComposeEmailInput): Promise<ComposeEmailResult> {
    const subject = input.subject?.trim() || "Follow up";
    return {
      to: input.to?.trim() || null,
      subject,
      body: [
        "Hi,",
        "",
        input.instruction.trim() || "I wanted to follow up with you.",
        "",
        "Best,"
      ].join("\n")
    };
  }

  async routeAssistantIntent(input: AssistantIntentInput): Promise<AssistantIntent> {
    const text = input.message.toLowerCase();
    if (/who are you/.test(text)) {
      return {
        type: "answer",
        message: "I'm ExecShield, your inbox assistant. I help summarize emails, find messages, and prepare Gmail drafts."
      };
    }
    if (/how are you|hello|hi\b/.test(text)) {
      return {
        type: "answer",
        message: "I'm ready. Ask me to find emails, summarize a selected email, or draft a reply."
      };
    }
    if (/summari[sz]e|summary|this email/.test(text)) return { type: "summarize_selected_email" };
    if (/draft|reply|respond|confirm|send/.test(text)) {
      return { type: "draft_reply", instruction: input.message };
    }
    if (/compose|new email|write an email/.test(text)) {
      return { type: "compose_new_email", instruction: input.message };
    }
    if (/find|search|last email|latest email|emails? from/.test(text)) {
      return { type: "search_emails", query: input.message };
    }
    return {
      type: "answer",
      message: "I'm ready. Ask me to find emails, summarize a selected email, or draft a reply."
    };
  }
}
