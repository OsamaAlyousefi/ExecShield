import { prisma } from "@/lib/db/prisma";
import { formatSearchResult } from "@/lib/assistant/tools";

export type ScheduleSearchResult = ReturnType<typeof formatSearchResult> & {
  score: number;
  reasons: string[];
};

type EmailCandidate = {
  id: string;
  senderName: string | null;
  senderEmail: string | null;
  subject: string | null;
  snippet: string | null;
  bodyText: string | null;
  receivedAt: Date;
  triage: { summary: string; primaryLabel: string | null; priority: number } | null;
};

const DIRECT_TERMS = ["interview", "meeting", "call", "appointment"];
const SCHEDULE_TERMS = [
  "schedule",
  "scheduled",
  "reschedule",
  "availability",
  "available",
  "calendar",
  "invite",
  "invitation",
  "conference",
  "agenda",
  "google meet",
  "zoom meeting",
  "microsoft teams",
  "teams meeting",
  "webinar",
  "session"
];
const PROMO_TERMS = [
  "discount",
  "offer",
  "sale",
  "promotion",
  "promo",
  "upgrade",
  "trial",
  "newsletter",
  "marketing",
  "save %",
  "limited time",
  "deal",
  "subscription",
  "payment confirmation",
  "invoice",
  "receipt",
  "statement",
  "bank",
  "card",
  "transaction",
  "job alert",
  "commented on your post",
  "security alert",
  "verification",
  "password",
  "2-step"
];

function textParts(email: EmailCandidate) {
  const subject = (email.subject ?? "").toLowerCase();
  const body = `${email.snippet ?? ""} ${email.bodyText ?? ""} ${email.triage?.summary ?? ""}`.toLowerCase();
  const sender = `${email.senderName ?? ""} ${email.senderEmail ?? ""}`.toLowerCase();
  const all = `${sender} ${subject} ${body}`;
  return { subject, body, sender, all };
}

function localDateKey(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join("-");
}

function dateMention(scope: "today" | "tomorrow" | "this_week", email: EmailCandidate) {
  const now = new Date();
  const { all } = textParts(email);
  if (scope === "today") {
    const todayFormats = [
      "today",
      now.toLocaleDateString(undefined, { month: "long", day: "numeric" }).toLowerCase(),
      now.toLocaleDateString(undefined, { month: "short", day: "numeric" }).toLowerCase(),
      now.toLocaleDateString(undefined, { weekday: "long" }).toLowerCase()
    ];
    return todayFormats.some((value) => all.includes(value));
  }
  if (scope === "tomorrow") return all.includes("tomorrow");
  return all.includes("this week");
}

function inScope(scope: "today" | "tomorrow" | "this_week", email: EmailCandidate) {
  const received = email.receivedAt;
  const now = new Date();
  if (scope === "today") {
    return localDateKey(received) === localDateKey(now) || dateMention(scope, email);
  }
  if (scope === "tomorrow") {
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    return localDateKey(received) === localDateKey(tomorrow) || dateMention(scope, email);
  }
  const start = new Date(now);
  start.setDate(now.getDate() - now.getDay());
  start.setHours(0, 0, 0, 0);
  return received >= start || dateMention(scope, email);
}

function scoreCandidate(email: EmailCandidate, scope: "today" | "tomorrow" | "this_week", type: "meeting" | "interview" | "any") {
  const { subject, body, sender, all } = textParts(email);
  const reasons: string[] = [];
  let score = 0;

  if (type === "interview" && !all.includes("interview")) {
    return { score: -100, reasons: ["not an interview email"] };
  }

  if (!DIRECT_TERMS.concat(SCHEDULE_TERMS).some((term) => all.includes(term)) && email.triage?.primaryLabel !== "Meeting update") {
    return { score: -100, reasons: ["no strong scheduling keyword"] };
  }

  if (DIRECT_TERMS.some((term) => subject.includes(term))) {
    score += 50;
    reasons.push("subject has direct meeting/interview term");
  }
  if (DIRECT_TERMS.some((term) => body.includes(term))) {
    score += 40;
    reasons.push("body has direct meeting/interview term");
  }
  if (SCHEDULE_TERMS.some((term) => subject.includes(term))) {
    score += 30;
    reasons.push("subject has scheduling term");
  }
  if (scope === "today" && localDateKey(email.receivedAt) === localDateKey(new Date())) {
    score += 25;
    reasons.push("received today");
  }
  if (scope === "today" && dateMention("today", email)) {
    score += 25;
    reasons.push("mentions today/date");
  }
  if (email.triage?.primaryLabel === "Meeting update") {
    score += 20;
    reasons.push("labeled Meeting update");
  }
  if (!/no-?reply|noreply/.test(sender)) {
    score += 15;
    reasons.push("sender is not no-reply");
  }

  if (PROMO_TERMS.some((term) => all.includes(term))) {
    score -= 100;
    reasons.push("excluded promotional/payment/security term");
  }
  if (/payment|invoice|bank|receipt|transaction|statement|card/.test(all)) {
    score -= 100;
    reasons.push("payment/invoice/bank signal");
  }
  if (/security|verification|password|2-step/.test(all)) {
    score -= 80;
    reasons.push("security/verification signal");
  }
  if (/no-?reply|noreply/.test(sender) && !/calendar|invite|google meet|zoom meeting|teams meeting/.test(all)) {
    score -= 50;
    reasons.push("no-reply sender without clear calendar invite");
  }
  if (scope === "today" && localDateKey(email.receivedAt) !== localDateKey(new Date()) && !dateMention("today", email)) {
    score -= 40;
    reasons.push("older than today and does not mention today");
  }

  return { score, reasons };
}

export async function findScheduleEmails(options: {
  scope: "today" | "tomorrow" | "this_week";
  type: "meeting" | "interview" | "any";
  limit?: number;
}): Promise<ScheduleSearchResult[]> {
  const emails = await prisma.emailMessage.findMany({
    take: 180,
    orderBy: { receivedAt: "desc" },
    include: { triage: true }
  });

  return emails
    .filter((email) => inScope(options.scope, email))
    .map((email) => {
      const scored = scoreCandidate(email, options.scope, options.type);
      return {
        email,
        score: scored.score,
        reasons: scored.reasons
      };
    })
    .filter((item) => item.score >= 50)
    .sort((a, b) => b.score - a.score)
    .slice(0, options.limit ?? 5)
    .map((item) => ({
      emailMessageId: item.email.id,
      sender: item.email.senderName || item.email.senderEmail || "Unknown sender",
      senderEmail: item.email.senderEmail,
      subject: item.email.subject || "(No subject)",
      summary: item.email.triage?.summary || item.email.snippet || "",
      receivedAt: item.email.receivedAt.toISOString(),
      label: item.email.triage?.primaryLabel ?? null,
      score: item.score,
      reasons: item.reasons
    }));
}

export async function debugScheduleSearch(query: string) {
  const lower = query.toLowerCase();
  const scope = lower.includes("tomorrow") ? "tomorrow" : lower.includes("this week") ? "this_week" : "today";
  const type = lower.includes("interview") ? "interview" : "any";
  const results = await findScheduleEmails({ scope, type, limit: 10 });
  return { detectedIntent: `${type}_${scope}`, results };
}
