import { prisma } from "@/lib/db/prisma";
import type { AssistantSearchRange } from "@/lib/assistant/query-router";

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

export type AssistantSearchResult = {
  emailMessageId: string;
  sender: string;
  senderEmail: string | null;
  subject: string;
  summary: string;
  receivedAt: string | null;
  label: string | null;
  reason: string;
  score: number;
};

export type AssistantSearchDebugCandidate = AssistantSearchResult & {
  includeReasons: string[];
  excludeReasons: string[];
  inRequestedRange: boolean;
};

const INTERVIEW_INCLUDE_TERMS = [
  "interview",
  "screening",
  "assessment",
  "technical interview",
  "hr interview",
  "recruiter",
  "recruitment",
  "hiring",
  "shortlisted",
  "shortlist",
  "candidate",
  "application update",
  "schedule interview",
  "reschedule interview",
  "availability for interview",
  "meeting with hiring team",
  "talent acquisition",
  "internship interview"
];

const EXCLUDE_TERMS = [
  "invoice",
  "payment",
  "receipt",
  "statement",
  "vat",
  "bank",
  "transaction",
  "verification",
  "password",
  "security alert",
  "2-step",
  "promotion",
  "discount",
  "newsletter",
  "offer",
  "sale",
  "commented on your post",
  "job alert",
  "new jobs similar",
  "unsubscribe",
  "marketing",
  "delivery failed",
  "undeliverable"
];

const MEETING_TERMS = [
  "meeting",
  "call",
  "appointment",
  "schedule",
  "scheduled",
  "reschedule",
  "availability",
  "available",
  "calendar",
  "invite",
  "invitation",
  "agenda",
  "google meet",
  "zoom meeting",
  "microsoft teams",
  "teams meeting"
];

function compact(value: string | null | undefined, max = 160) {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function textParts(email: EmailCandidate) {
  const sender = `${email.senderName ?? ""} ${email.senderEmail ?? ""}`.toLowerCase();
  const subject = (email.subject ?? "").toLowerCase();
  const body = `${email.snippet ?? ""} ${email.bodyText ?? ""} ${email.triage?.summary ?? ""}`.toLowerCase();
  const all = `${sender} ${subject} ${body}`;
  return { sender, subject, body, all };
}

function hasAny(text: string, terms: string[]) {
  return terms.some((term) => text.includes(term));
}

export function getAssistantTimezone() {
  return process.env.ASSISTANT_TIMEZONE || process.env.TZ || "Asia/Dubai";
}

function zonedParts(date: Date, timeZone = getAssistantTimezone()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
    second: value("second")
  };
}

function offsetMillisAt(date: Date, timeZone = getAssistantTimezone()) {
  const parts = zonedParts(date, timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - date.getTime();
}

function zonedDateStartToUtc(year: number, month: number, day: number, timeZone = getAssistantTimezone()) {
  const utcGuess = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
  const firstPass = new Date(utcGuess.getTime() - offsetMillisAt(utcGuess, timeZone));
  return new Date(utcGuess.getTime() - offsetMillisAt(firstPass, timeZone));
}

function addLocalDays(year: number, month: number, day: number, days: number, timeZone = getAssistantTimezone()) {
  const baseNoonUtc = new Date(Date.UTC(year, month - 1, day + days, 12, 0, 0));
  const parts = zonedParts(baseNoonUtc, timeZone);
  return { year: parts.year, month: parts.month, day: parts.day };
}

function startOfZonedDay(date: Date, timeZone = getAssistantTimezone()) {
  const parts = zonedParts(date, timeZone);
  return zonedDateStartToUtc(parts.year, parts.month, parts.day, timeZone);
}

export function getDateRangeBounds(range: AssistantSearchRange, now = new Date()) {
  if (range === "all_synced") return {};
  const timeZone = getAssistantTimezone();

  if (range === "today") {
    const parts = zonedParts(now, timeZone);
    const start = zonedDateStartToUtc(parts.year, parts.month, parts.day, timeZone);
    const next = addLocalDays(parts.year, parts.month, parts.day, 1, timeZone);
    const end = zonedDateStartToUtc(next.year, next.month, next.day, timeZone);
    return { start, end };
  }

  if (range === "yesterday") {
    const parts = zonedParts(now, timeZone);
    const previous = addLocalDays(parts.year, parts.month, parts.day, -1, timeZone);
    const start = zonedDateStartToUtc(previous.year, previous.month, previous.day, timeZone);
    const end = zonedDateStartToUtc(parts.year, parts.month, parts.day, timeZone);
    return { start, end };
  }

  if (range === "tomorrow") {
    const parts = zonedParts(now, timeZone);
    const tomorrow = addLocalDays(parts.year, parts.month, parts.day, 1, timeZone);
    const next = addLocalDays(parts.year, parts.month, parts.day, 2, timeZone);
    const start = zonedDateStartToUtc(tomorrow.year, tomorrow.month, tomorrow.day, timeZone);
    const end = zonedDateStartToUtc(next.year, next.month, next.day, timeZone);
    return { start, end };
  }

  if (range === "this_week") {
    const local = zonedParts(now, timeZone);
    const localNoon = new Date(Date.UTC(local.year, local.month - 1, local.day, 12, 0, 0));
    const day = localNoon.getUTCDay();
    const daysSinceMonday = day === 0 ? 6 : day - 1;
    const monday = addLocalDays(local.year, local.month, local.day, -daysSinceMonday, timeZone);
    const nextMonday = addLocalDays(monday.year, monday.month, monday.day, 7, timeZone);
    const start = zonedDateStartToUtc(monday.year, monday.month, monday.day, timeZone);
    const end = zonedDateStartToUtc(nextMonday.year, nextMonday.month, nextMonday.day, timeZone);
    return { start, end };
  }

  if (range === "this_month") {
    const local = zonedParts(now, timeZone);
    const start = zonedDateStartToUtc(local.year, local.month, 1, timeZone);
    return { start };
  }

  const start = new Date(now);
  start.setDate(now.getDate() - (range === "last_7_days" ? 7 : 30));
  return { start };
}

/** Start/end (UTC) of a specific calendar day (YYYY-MM-DD) in the user's timezone. */
export function getSpecificDayBounds(dateStr: string) {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const start = zonedDateStartToUtc(year, month, day);
  const next = addLocalDays(year, month, day, 1);
  const end = zonedDateStartToUtc(next.year, next.month, next.day);
  return { start, end };
}

export function dateRangeLabel(range: AssistantSearchRange) {
  return (
    {
      today: "today",
      yesterday: "yesterday",
      tomorrow: "tomorrow",
      this_week: "this week",
      last_7_days: "the last 7 days",
      last_30_days: "the last 30 days",
      this_month: "this month",
      all_synced: "all synced email"
    } satisfies Record<AssistantSearchRange, string>
  )[range];
}

function inRange(email: EmailCandidate, range: AssistantSearchRange) {
  const { start, end } = getDateRangeBounds(range);
  if (start && email.receivedAt < start) return false;
  if (end && email.receivedAt >= end) return false;
  return true;
}

function toResult(email: EmailCandidate, score: number, reasons: string[]): AssistantSearchResult {
  return {
    emailMessageId: email.id,
    sender: email.senderName || email.senderEmail || "Unknown sender",
    senderEmail: email.senderEmail,
    subject: email.subject || "(No subject)",
    summary: compact(email.triage?.summary || email.snippet || email.bodyText),
    receivedAt: email.receivedAt.toISOString(),
    label: email.triage?.primaryLabel ?? null,
    reason: reasons[0] ?? "Matched deterministic search criteria",
    score
  };
}

function scoreInterviewCandidate(email: EmailCandidate, range: AssistantSearchRange) {
  const { sender, subject, body, all } = textParts(email);
  const includeReasons: string[] = [];
  const excludeReasons: string[] = [];
  let score = 0;

  if (!hasAny(all, INTERVIEW_INCLUDE_TERMS)) {
    excludeReasons.push("No strong interview-related term");
    score -= 100;
  }

  if (subject.includes("interview")) {
    score += 80;
    includeReasons.push("Subject mentions interview");
  }
  if (/schedule interview|availability for interview|reschedule interview|technical interview|hr interview/.test(body)) {
    score += 70;
    includeReasons.push("Body mentions interview scheduling");
  } else if (body.includes("interview")) {
    score += 60;
    includeReasons.push("Body mentions interview");
  }
  if (/recruiter|talent|hr|careers|hiring/.test(sender)) {
    score += 60;
    includeReasons.push("Sender looks like recruiter, HR, careers, or hiring");
  }
  if (/screening|assessment|shortlisted|shortlist/.test(subject)) {
    score += 50;
    includeReasons.push("Subject mentions screening, assessment, or shortlist");
  }
  if (/candidate|recruitment|application update/.test(`${subject} ${body}`)) {
    score += 40;
    includeReasons.push("Content mentions candidate, recruitment, or application update");
  }
  if (inRange(email, range)) {
    score += 25;
    includeReasons.push("Received within requested date range");
  }

  if (/invoice|payment|receipt|statement|vat|bank|transaction/.test(all)) {
    score -= 120;
    excludeReasons.push("Financial, invoice, VAT, bank, or payment signal");
  }
  if (/security|password|verification|2-step/.test(all)) {
    score -= 100;
    excludeReasons.push("Security, password, or verification signal");
  }
  if (/promotion|discount|newsletter|offer|sale|unsubscribe|marketing|commented on your post/.test(all)) {
    score -= 100;
    excludeReasons.push("Promotional, newsletter, social, or marketing signal");
  }
  if (/(linkedin|indeed).*(job alert|new jobs similar|job recommendation)|(?:job alert|new jobs similar).*(linkedin|indeed)/.test(all) && !/interview/.test(all)) {
    score -= 80;
    excludeReasons.push("LinkedIn or Indeed job alert without explicit interview");
  }
  if (/delivery failed|undeliverable/.test(all) && !/interview/.test(subject)) {
    score -= 70;
    excludeReasons.push("Delivery failure without original interview subject");
  }
  if (/no-?reply|noreply/.test(sender) && !/interview|screening|assessment/.test(subject)) {
    score -= 50;
    excludeReasons.push("No-reply sender without a clear interview subject");
  }

  return { score, includeReasons, excludeReasons };
}

function scoreMeetingCandidate(email: EmailCandidate, range: AssistantSearchRange) {
  const { sender, subject, body, all } = textParts(email);
  const includeReasons: string[] = [];
  const excludeReasons: string[] = [];
  let score = 0;

  if (!hasAny(all, MEETING_TERMS) && email.triage?.primaryLabel !== "Meeting update") {
    excludeReasons.push("No strong meeting or scheduling term");
    score -= 100;
  }

  if (/meeting|call|appointment|calendar invite|google meet|zoom meeting|teams meeting/.test(subject)) {
    score += 70;
    includeReasons.push("Subject has a clear meeting term");
  }
  if (/schedule|scheduled|reschedule|availability|available|google meet|zoom meeting|microsoft teams|teams meeting/.test(body)) {
    score += 50;
    includeReasons.push("Body has scheduling details");
  }
  if (/calendar|scheduler|assistant|recruiter|hr|talent|careers/.test(sender)) {
    score += 30;
    includeReasons.push("Sender looks scheduling-related");
  }
  if (email.triage?.primaryLabel === "Meeting update") {
    score += 30;
    includeReasons.push("AI triage labeled it Meeting update");
  }
  if (inRange(email, range)) {
    score += 25;
    includeReasons.push("Received within requested date range");
  }

  if (/invoice|payment|receipt|statement|vat|bank|transaction|tabby/.test(all)) {
    score -= 120;
    excludeReasons.push("Payment, invoice, bank, or Tabby signal");
  }
  if (/security|password|verification|2-step/.test(all)) {
    score -= 100;
    excludeReasons.push("Security, password, or verification signal");
  }
  if (/promotion|discount|newsletter|offer|sale|unsubscribe|marketing|webinar promotion|product update/.test(all)) {
    score -= 100;
    excludeReasons.push("Promotional, newsletter, or marketing signal");
  }
  if (/zoom/.test(sender) && /webinar|promotion|upgrade|trial|newsletter|offer/.test(all)) {
    score -= 100;
    excludeReasons.push("Zoom promotional content");
  }
  if (/no-?reply|noreply/.test(sender) && !/calendar|invite|google meet|zoom meeting|teams meeting|appointment/.test(all)) {
    score -= 50;
    excludeReasons.push("No-reply sender without a clear meeting invite");
  }

  return { score, includeReasons, excludeReasons };
}

async function getCandidates(range: AssistantSearchRange) {
  const { start, end } = getDateRangeBounds(range);
  return prisma.emailMessage.findMany({
    take: 250,
    where: {
      ...(start || end
        ? {
            receivedAt: {
              ...(start ? { gte: start } : {}),
              ...(end ? { lt: end } : {})
            }
          }
        : {})
    },
    orderBy: { receivedAt: "desc" },
    include: { triage: true }
  });
}

export async function findInterviewEmails(options: {
  range: AssistantSearchRange;
  limit: number;
}): Promise<AssistantSearchResult[]> {
  const emails = await getCandidates(options.range);
  return emails
    .map((email) => {
      const scored = scoreInterviewCandidate(email, options.range);
      return { email, ...scored };
    })
    .filter((item) => item.score >= 50)
    .sort((a, b) => b.score - a.score)
    .slice(0, options.limit)
    .map((item) => toResult(item.email, item.score, item.includeReasons));
}

export async function findMeetingEmails(options: {
  range: AssistantSearchRange;
  limit: number;
}): Promise<AssistantSearchResult[]> {
  const emails = await getCandidates(options.range);
  return emails
    .map((email) => {
      const scored = scoreMeetingCandidate(email, options.range);
      return { email, ...scored };
    })
    .filter((item) => item.score >= 50)
    .sort((a, b) => b.score - a.score)
    .slice(0, options.limit)
    .map((item) => toResult(item.email, item.score, item.includeReasons));
}

export async function debugAssistantSearch(query: string, options?: { limit?: number }) {
  const { routeLocalAssistantQuery } = await import("@/lib/assistant/query-router");
  const routed = routeLocalAssistantQuery(query);
  const emails = await getCandidates(routed.range);
  const scorer =
    routed.intent === "interview_search"
      ? scoreInterviewCandidate
      : routed.intent === "meeting_search"
        ? scoreMeetingCandidate
        : scoreMeetingCandidate;

  const candidates: AssistantSearchDebugCandidate[] = emails
    .map((email) => {
      const scored = scorer(email, routed.range);
      return {
        ...toResult(email, scored.score, scored.includeReasons),
        includeReasons: scored.includeReasons,
        excludeReasons: scored.excludeReasons,
        inRequestedRange: inRange(email, routed.range)
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, options?.limit ?? 20);

  return {
    detectedIntent: routed.intent,
    dateRange: routed.range,
    dateRangeLabel: dateRangeLabel(routed.range),
    senderQuery: routed.senderQuery ?? null,
    candidates
  };
}
