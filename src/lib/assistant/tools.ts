import { google } from "googleapis";
import { getAIProvider } from "@/lib/ai/provider";
import type { AssistantSearchRange } from "@/lib/assistant/query-router";
import { getAssistantTimezone, getDateRangeBounds } from "@/lib/assistant/search-tools";
import { prisma } from "@/lib/db/prisma";
import { getGoogleAuthClient } from "@/lib/gmail/auth";
import { buildNewEmailRaw, buildReplyRaw } from "@/lib/gmail/parser";

export type AssistantEmailContext = {
  id: string;
  gmailThreadId: string;
  rfcMessageId: string | null;
  referencesHeader: string | null;
  sender: string | null;
  senderEmail: string | null;
  subject: string | null;
  snippet: string | null;
  bodyText: string | null;
  summary: string | null;
  label: string | null;
  action?: string | null;
  priority?: number | null;
  receivedAt?: string | null;
};

type DraftActionData = {
  to: string;
  subject: string;
  body: string;
  threadId?: string | null;
  emailMessageId?: string | null;
};

const MEETING_KEYWORDS = [
  "interview",
  "meeting",
  "call",
  "appointment",
  "schedule",
  "reschedule",
  "availability",
  "calendar",
  "invite",
  "conference",
  "agenda",
  "google meet",
  "zoom meeting",
  "teams meeting"
];

const PROMO_KEYWORDS = [
  "promo",
  "promotion",
  "discount",
  "newsletter",
  "sale",
  "offer",
  "upgrade",
  "trial",
  "marketing",
  "webinar promotion",
  "product update",
  "no-reply marketing",
  "save ",
  "% off"
];

function compact(value: string | null | undefined, max = 700) {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function scoreEmail(email: AssistantEmailContext, terms: string[]) {
  const sender = `${email.sender ?? ""} ${email.senderEmail ?? ""}`.toLowerCase();
  const subject = (email.subject ?? "").toLowerCase();
  const label = (email.label ?? "").toLowerCase();
  const summary = (email.summary ?? "").toLowerCase();
  const body = `${email.snippet ?? ""} ${email.bodyText ?? ""}`.toLowerCase();
  const promotional = isPromotionalEmail(email);

  const score = terms.reduce((total, term) => {
    let next = total;
    if (sender.includes(term)) next += 8;
    if (subject.includes(term)) next += 7;
    if (label.includes(term)) next += 4;
    if (summary.includes(term)) next += 3;
    if (body.includes(term)) next += 1;
    return next;
  }, 0);

  return promotional && !terms.some((term) => PROMO_KEYWORDS.some((promo) => promo.includes(term)))
    ? score - 5
    : score;
}

function toContext(email: {
  id: string;
  gmailThreadId: string;
  rfcMessageId: string | null;
  referencesHeader: string | null;
  senderName: string | null;
  senderEmail: string | null;
  subject: string | null;
  snippet: string | null;
  bodyText: string | null;
  receivedAt?: Date;
  triage: { summary: string; primaryLabel: string | null; action?: string | null; priority?: number | null } | null;
}): AssistantEmailContext {
  return {
    id: email.id,
    gmailThreadId: email.gmailThreadId,
    rfcMessageId: email.rfcMessageId,
    referencesHeader: email.referencesHeader,
    sender: email.senderName,
    senderEmail: email.senderEmail,
    subject: email.subject,
    snippet: email.snippet,
    bodyText: email.bodyText,
    summary: email.triage?.summary ?? null,
    label: email.triage?.primaryLabel ?? null,
    action: email.triage?.action ?? null,
    priority: email.triage?.priority ?? null,
    receivedAt: email.receivedAt?.toISOString() ?? null
  };
}

function receivedAtWhere(range?: AssistantSearchRange | null) {
  if (!range || range === "all_synced") return {};
  const { start, end } = getDateRangeBounds(range);
  return start || end
    ? {
        receivedAt: {
          ...(start ? { gte: start } : {}),
          ...(end ? { lt: end } : {})
        }
      }
    : {};
}

export async function getSyncedEmailHealth(range?: AssistantSearchRange | null) {
  const [totalCount, latest, oldest, latestSync, sampleEmails, rangeCount] = await Promise.all([
    prisma.emailMessage.count(),
    prisma.emailMessage.findFirst({
      orderBy: { receivedAt: "desc" },
      select: { receivedAt: true }
    }),
    prisma.emailMessage.findFirst({
      orderBy: { receivedAt: "asc" },
      select: { receivedAt: true }
    }),
    prisma.$queryRaw<Array<{ createdAt: Date | string }>>`
      SELECT "createdAt" FROM "SyncLog" ORDER BY "createdAt" DESC LIMIT 1
    `,
    prisma.emailMessage.findMany({
      take: 5,
      orderBy: { receivedAt: "desc" },
      select: { receivedAt: true, subject: true, senderEmail: true }
    }),
    range && range !== "all_synced"
      ? prisma.emailMessage.count({ where: receivedAtWhere(range) })
      : Promise.resolve(0)
  ]);

  return {
    totalCount,
    rangeCount,
    latestReceivedAt: latest?.receivedAt.toISOString() ?? null,
    oldestReceivedAt: oldest?.receivedAt.toISOString() ?? null,
    latestSyncAt: latestSync[0]?.createdAt ? new Date(latestSync[0].createdAt).toISOString() : null,
    sampleReceivedDates: sampleEmails.map((email) => email.receivedAt.toISOString()),
    sampleEmails: sampleEmails.map((email) => ({
      receivedAt: email.receivedAt.toISOString(),
      subject: email.subject,
      senderEmail: email.senderEmail
    }))
  };
}

export async function logAssistantDateDebug(input: {
  message: string;
  range: AssistantSearchRange;
  queryKind: string;
}) {
  if (!/\btoday\b|\bthis morning\b|\btonight\b/i.test(input.message)) return;
  const { start, end } = getDateRangeBounds(input.range);
  const health = await getSyncedEmailHealth(input.range);
  console.info("[Assistant Debug] queryKind:", input.queryKind);
  console.info("[Assistant Debug] timezone:", getAssistantTimezone());
  console.info("[Assistant Debug] localDate:", new Date().toLocaleDateString("en-CA", { timeZone: getAssistantTimezone() }));
  console.info("[Assistant Debug] todayStart:", start?.toISOString() ?? null);
  console.info("[Assistant Debug] tomorrowStart:", end?.toISOString() ?? null);
  console.info("[Assistant Debug] userId:", "local-single-account");
  console.info("[Assistant Debug] emailAccountId:", "google");
  console.info("[Assistant Debug] databaseQueryFilters:", {
    receivedAt: {
      ...(start ? { gte: start.toISOString() } : {}),
      ...(end ? { lt: end.toISOString() } : {})
    }
  });
  console.info("[Assistant Debug] totalSyncedEmails:", health.totalCount);
  console.info("[Assistant Debug] matchedTodayEmails:", health.rangeCount);
  console.info("[Assistant Debug] sampleReceivedDates:", health.sampleReceivedDates);
}

export async function searchEmails(input: { query: string; range?: AssistantSearchRange | null }) {
  const terms = input.query
    .toLowerCase()
    .split(/\s+/)
    .map((term) => term.replace(/[^a-z0-9@._-]/gi, ""))
    .filter((term) => term.length > 1);

  const emails = await prisma.emailMessage.findMany({
    take: 120,
    where: receivedAtWhere(input.range),
    orderBy: { receivedAt: "desc" },
    include: { triage: true }
  });

  return emails
    .map(toContext)
    .map((email) => ({ email, score: scoreEmail(email, terms) }))
    .filter((item) => item.score > 0 || terms.length === 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((item) => item.email);
}

export async function getEmailsInDateRange(input: { range: AssistantSearchRange; limit?: number }) {
  const emails = await prisma.emailMessage.findMany({
    take: input.limit ?? 10,
    where: receivedAtWhere(input.range),
    orderBy: { receivedAt: "desc" },
    include: { triage: true }
  });

  return emails.map(toContext);
}

export async function getLatestEmail() {
  const email = await prisma.emailMessage.findFirst({
    orderBy: { receivedAt: "desc" },
    include: { triage: true }
  });
  return email ? toContext(email) : null;
}

function isLikelyLowValue(email: AssistantEmailContext) {
  const text = textForSchedule(email);
  return (
    ["FYI", "Low priority", "Notification"].includes(email.label ?? "") ||
    /promo|promotion|discount|newsletter|job alert|commented on your post|payment confirmation|receipt|transaction/.test(text)
  );
}

export async function getNeedsAttentionEmails(input?: { range?: AssistantSearchRange | null }) {
  const emails = await prisma.emailMessage.findMany({
    take: 120,
    where: receivedAtWhere(input?.range),
    orderBy: { receivedAt: "desc" },
    include: { triage: true }
  });
  const order = ["To respond", "Decision needed", "Meeting update", "Delegate"];

  return emails
    .map(toContext)
    .filter((email) => !isLikelyLowValue(email))
    .filter(
      (email) =>
        order.includes(email.label ?? "") ||
        (email.priority ?? 0) >= 70
    )
    .sort((a, b) => {
      const labelDiff =
        (order.indexOf(a.label ?? "") === -1 ? 99 : order.indexOf(a.label ?? "")) -
        (order.indexOf(b.label ?? "") === -1 ? 99 : order.indexOf(b.label ?? ""));
      if (labelDiff !== 0) return labelDiff;
      return (b.priority ?? 0) - (a.priority ?? 0);
    })
    .slice(0, 5);
}

export async function getNeedsReplyEmails(input?: { range?: AssistantSearchRange | null }) {
  const emails = await prisma.emailMessage.findMany({
    take: 120,
    where: receivedAtWhere(input?.range),
    orderBy: { receivedAt: "desc" },
    include: { triage: true }
  });

  return emails
    .map(toContext)
    .filter((email) => ["To respond", "Decision needed", "Meeting update"].includes(email.label ?? ""))
    .filter((email) => {
      const sender = `${email.sender ?? ""} ${email.senderEmail ?? ""}`.toLowerCase();
      const text = textForSchedule(email);
      return !/no-?reply|noreply/.test(sender) || /confirm|please respond|reply|availability|reschedule/.test(text);
    })
    .filter((email) => !isLikelyLowValue(email))
    .slice(0, 5);
}

export async function searchEmailsBySender(senderQuery: string, options?: { range?: AssistantSearchRange | null }) {
  const query = senderQuery.toLowerCase().trim();
  const emails = await prisma.emailMessage.findMany({
    take: 160,
    where: receivedAtWhere(options?.range),
    orderBy: { receivedAt: "desc" },
    include: { triage: true }
  });

  return emails
    .map(toContext)
    .map((email) => {
      const sender = `${email.sender ?? ""} ${email.senderEmail ?? ""}`.toLowerCase();
      const subject = (email.subject ?? "").toLowerCase();
      const body = `${email.snippet ?? ""} ${email.bodyText ?? ""}`.toLowerCase();
      let score = 0;
      if (sender === query) score += 100;
      if (sender.includes(query)) score += 80;
      if (subject.includes(query)) score += 20;
      if (body.includes(query)) score += 5;
      return { email, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((item) => item.email);
}

export async function getSelectedEmailContext(selectedEmailId?: string | null) {
  if (!selectedEmailId) return null;
  const email = await prisma.emailMessage.findUnique({
    where: { id: selectedEmailId },
    include: { triage: true }
  });
  return email ? toContext(email) : null;
}

export async function getEmailContextById(emailMessageId?: string | null) {
  if (!emailMessageId) return null;
  const email = await prisma.emailMessage.findUnique({
    where: { id: emailMessageId },
    include: { triage: true }
  });
  return email ? toContext(email) : null;
}

function compactContextEmail(email: AssistantEmailContext, bodyLimit = 0) {
  return {
    id: email.id,
    sender: email.sender,
    senderEmail: email.senderEmail,
    subject: email.subject,
    summary: compact(email.summary || email.snippet, 120),
    body: bodyLimit > 0 ? compact(email.bodyText || email.snippet, bodyLimit) : undefined,
    receivedAt: email.receivedAt,
    label: email.label,
    action: email.action,
    priority: email.priority
  };
}

export async function getAssistantInboxContext(selectedEmailId?: string | null) {
  const [selected, latest, priority] = await Promise.all([
    getSelectedEmailContext(selectedEmailId),
    prisma.emailMessage.findMany({
      take: 10,
      orderBy: { receivedAt: "desc" },
      include: { triage: true }
    }),
    prisma.emailMessage.findMany({
      take: 40,
      orderBy: { receivedAt: "desc" },
      include: { triage: true }
    })
  ]);

  const priorityEmails = priority
    .filter((email) => (email.triage?.priority ?? 0) >= 70)
    .sort((a, b) => (b.triage?.priority ?? 0) - (a.triage?.priority ?? 0))
    .slice(0, 10);

  return {
    selectedEmail: selected ? compactContextEmail(selected, 1500) : null,
    latestEmails: latest.map(toContext).map((email) => compactContextEmail(email)),
    priorityEmails: priorityEmails.map(toContext).map((email) => compactContextEmail(email)),
    labels: ["To respond", "Decision needed", "Delegate", "FYI", "Low priority", "Notification", "Meeting update"]
  };
}

export async function getAttentionSummary(input?: { range?: AssistantSearchRange | null }) {
  const emails = await prisma.emailMessage.findMany({
    take: 120,
    where: receivedAtWhere(input?.range),
    orderBy: { receivedAt: "desc" },
    include: { triage: true }
  });

  return emails
    .filter(
      (email) =>
        (email.triage?.priority ?? 0) >= 70 ||
        ["To respond", "Decision needed", "Meeting update"].includes(email.triage?.primaryLabel ?? "")
    )
    .slice(0, 8)
    .map(toContext);
}

function textForSchedule(email: AssistantEmailContext) {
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

function isPromotionalEmail(email: AssistantEmailContext) {
  const text = textForSchedule(email);
  const sender = `${email.sender ?? ""} ${email.senderEmail ?? ""}`.toLowerCase();
  return (
    PROMO_KEYWORDS.some((keyword) => text.includes(keyword)) ||
    (/no-?reply|newsletter|marketing/.test(sender) && /offer|sale|upgrade|trial|discount|save/.test(text))
  );
}

function isScheduleEmail(email: AssistantEmailContext) {
  const text = textForSchedule(email);
  return email.label === "Meeting update" || MEETING_KEYWORDS.some((keyword) => text.includes(keyword));
}

function localDateKey(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join("-");
}

function mentionsDateScope(email: AssistantEmailContext, dateScope: "today" | "tomorrow" | "this_week" | "any") {
  if (dateScope === "any") return true;
  const text = textForSchedule(email);
  const now = new Date();
  const received = email.receivedAt ? new Date(email.receivedAt) : null;

  if (dateScope === "today") {
    const today = localDateKey(now);
    const formatted = [
      now.toLocaleDateString(undefined, { month: "long", day: "numeric" }).toLowerCase(),
      now.toLocaleDateString(undefined, { month: "short", day: "numeric" }).toLowerCase()
    ];
    return (
      (received && localDateKey(received) === today) ||
      text.includes("today") ||
      formatted.some((value) => text.includes(value))
    );
  }

  if (dateScope === "tomorrow") {
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    return (
      (received && localDateKey(received) === localDateKey(tomorrow)) ||
      text.includes("tomorrow")
    );
  }

  const weekAgo = new Date(now);
  weekAgo.setDate(now.getDate() - 7);
  return Boolean(received && received >= weekAgo) || text.includes("this week");
}

export async function findScheduleEmails(input: { dateScope: "today" | "tomorrow" | "this_week" | "any" }) {
  const emails = await prisma.emailMessage.findMany({
    take: 160,
    orderBy: { receivedAt: "desc" },
    include: { triage: true }
  });

  return emails
    .map(toContext)
    .filter((email) => isScheduleEmail(email))
    .filter((email) => !isPromotionalEmail(email))
    .filter((email) => mentionsDateScope(email, input.dateScope))
    .slice(0, 5);
}

export async function draftReply(email: AssistantEmailContext, instruction?: string | null) {
  if (!email.senderEmail) {
    throw new Error("Recipient is unclear. Select an email with a sender address.");
  }

  const provider = getAIProvider();
  const replies = await provider.draftReplies({
    sender: email.senderEmail,
    subject: email.subject,
    bodyText: email.bodyText ?? email.snippet,
    summary: email.summary,
    action: null,
    instruction
  });
  const reply = replies[0];
  if (!reply?.body.trim()) {
    throw new Error("AI did not generate a usable reply.");
  }

  return {
    to: email.senderEmail,
    subject: /^re:/i.test(email.subject ?? "") ? email.subject ?? "Re:" : `Re: ${email.subject ?? ""}`.trim(),
    body: reply.body,
    threadId: email.gmailThreadId,
    emailMessageId: email.id
  } satisfies DraftActionData;
}

export async function composeNewEmail(input: {
  instruction: string;
  to?: string | null;
  subject?: string | null;
}) {
  const provider = getAIProvider();
  return provider.composeEmail(input);
}

export async function createGmailDraft(data: DraftActionData) {
  if (!data.to?.trim() || !data.subject?.trim() || !data.body?.trim()) {
    throw new Error("To, subject, and body are required.");
  }

  const auth = await getGoogleAuthClient();
  const gmail = google.gmail({ version: "v1", auth });

  if (data.emailMessageId) {
    const email = await prisma.emailMessage.findUnique({
      where: { id: data.emailMessageId }
    });
    if (email) {
      const raw = buildReplyRaw({
        to: data.to,
        subject: data.subject,
        body: data.body,
        rfcMessageId: email.rfcMessageId,
        referencesHeader: email.referencesHeader
      });

      const response = await gmail.users.drafts.create({
        userId: "me",
        requestBody: {
          message: {
            raw,
            threadId: email.gmailThreadId
          }
        }
      });

      await prisma.messageState.upsert({
        where: { emailMessageId: email.id },
        update: { status: "draft_created" },
        create: { emailMessageId: email.id, status: "draft_created" }
      });

      return response.data.id ?? null;
    }
  }

  const raw = buildNewEmailRaw({
    to: data.to,
    subject: data.subject,
    body: data.body
  });
  const response = await gmail.users.drafts.create({
    userId: "me",
    requestBody: { message: { raw, threadId: data.threadId ?? undefined } }
  });
  return response.data.id ?? null;
}

export async function checkCalendarAvailability() {
  return {
    connected: false,
    message: "Calendar integration is not connected yet. It will require Google Calendar API scopes."
  };
}

export async function createCalendarEvent() {
  return {
    connected: false,
    message: "Calendar event creation is a future confirmed action."
  };
}

export function emailSummaryLine(email: AssistantEmailContext) {
  const sender = email.sender || email.senderEmail || "Unknown sender";
  const subject = email.subject || "(No subject)";
  const summary = compact(email.summary || email.snippet || email.bodyText, 180);
  return `${sender} - ${subject}${summary ? `: ${summary}` : ""}`;
}

export function formatSearchResult(email: AssistantEmailContext) {
  return {
    emailMessageId: email.id,
    sender: email.sender || email.senderEmail || "Unknown sender",
    senderEmail: email.senderEmail,
    subject: email.subject || "(No subject)",
    summary: compact(email.summary || email.snippet || email.bodyText, 160),
    receivedAt: email.receivedAt,
    label: email.label
  };
}
