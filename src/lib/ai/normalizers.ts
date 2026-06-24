import { clampPriority } from "@/lib/ai/json";
import type { ReplyVariant, TriageEmailInput, TriageEmailResult } from "@/lib/ai/types";

const ALLOWED_BUCKETS = ["decide_now", "delegate", "fyi", "can_wait"] as const;
const ALLOWED_RISK = ["low", "medium", "high"] as const;
const ALLOWED_LABELS = [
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
const LABEL_PRIORITY = [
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
] as const;

export function compactEmail(email: TriageEmailInput) {
  return {
    ...email,
    // Security: only a bounded text excerpt is sent to the AI provider.
    bodyText: email.bodyText?.slice(0, 5000) ?? null
  };
}

export function normalizeTriageResult(value: Partial<TriageEmailResult>): TriageEmailResult {
  const bucket = ALLOWED_BUCKETS.includes(value.bucket as TriageEmailResult["bucket"])
    ? (value.bucket as TriageEmailResult["bucket"])
    : "can_wait";
  const riskLevel = ALLOWED_RISK.includes(value.riskLevel as TriageEmailResult["riskLevel"])
    ? (value.riskLevel as TriageEmailResult["riskLevel"])
    : "low";

  if (!value.id) {
    throw new Error("AI triage result missing id.");
  }

  const labels = new Set<string>();
  if (ALLOWED_LABELS.includes(value.primaryLabel as (typeof ALLOWED_LABELS)[number])) {
    labels.add(String(value.primaryLabel));
  }
  if (Array.isArray(value.secondaryLabels)) {
    for (const label of value.secondaryLabels) {
      if (ALLOWED_LABELS.includes(label as (typeof ALLOWED_LABELS)[number])) {
        labels.add(String(label));
      }
    }
  }
  if (bucket === "decide_now") labels.add("Decision needed");
  if (bucket === "delegate") labels.add("Delegate");
  if (bucket === "fyi") labels.add("FYI");
  if (bucket === "can_wait") labels.add("Low priority");
  if (riskLevel !== "low") labels.add("Risk flagged");
  if (clampPriority(value.priority) >= 75) labels.add("Decision needed");
  if (clampPriority(value.priority) <= 35) labels.add("Low priority");
  if (labels.size === 0) labels.add("FYI");

  const primaryLabel = LABEL_PRIORITY.find((label) => labels.has(label)) ?? "FYI";
  labels.delete(primaryLabel);

  return {
    id: String(value.id),
    priority: clampPriority(value.priority),
    bucket,
    primaryLabel,
    secondaryLabels: [...labels].slice(0, 8),
    summary: String(value.summary ?? "No summary"),
    action: String(value.action ?? "Review"),
    delegateTo: value.delegateTo ? String(value.delegateTo) : null,
    priorityReason: String(value.priorityReason ?? "No reason provided"),
    riskLevel,
    riskReason: String(value.riskReason ?? "No risk reason provided"),
    riskSignals: Array.isArray(value.riskSignals)
      ? value.riskSignals.map(String).slice(0, 10)
      : [],
    tasks: Array.isArray(value.tasks) ? value.tasks.map(String).slice(0, 10) : [],
    followUp: {
      needed: Boolean(value.followUp?.needed),
      suggestedDateText: value.followUp?.suggestedDateText
        ? String(value.followUp.suggestedDateText)
        : null,
      reason: value.followUp?.reason ? String(value.followUp.reason) : null
    }
  };
}

export function normalizeReply(value: Partial<ReplyVariant>, index: number): ReplyVariant {
  return {
    label: String(value.label ?? `Option ${index + 1}`).slice(0, 80),
    body: String(value.body ?? "").trim()
  };
}
