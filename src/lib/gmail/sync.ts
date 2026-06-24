import { google } from "googleapis";
import { randomUUID } from "crypto";
import { prisma } from "@/lib/db/prisma";
import { getGoogleAuthClient } from "@/lib/gmail/auth";
import { parseGmailMessage } from "@/lib/gmail/parser";

export type SyncMode = "inbox_recent" | "unread" | "recent30" | "recent90" | "all_recent" | "refresh_latest";

const QUERY_BY_MODE: Record<SyncMode, string> = {
  inbox_recent: "in:inbox newer_than:30d",
  unread: "in:inbox is:unread newer_than:30d",
  recent30: "newer_than:30d",
  recent90: "newer_than:90d",
  all_recent: "newer_than:30d",
  refresh_latest: "in:inbox newer_than:30d"
};

const MAX_RESULTS_BY_MODE: Record<SyncMode, number> = {
  inbox_recent: 50,
  unread: 50,
  recent30: 50,
  recent90: 50,
  all_recent: 50,
  refresh_latest: 20
};

type SyncAttempt = {
  query: string;
  ids: string[];
  gmail: ReturnType<typeof google.gmail>;
};

function logSync(message: string, extra?: unknown) {
  if (extra === undefined) {
    console.info(`[gmail-sync] ${message}`);
  } else {
    console.info(`[gmail-sync] ${message}`, extra);
  }
}

async function listMessageIds(q: string, maxResults: number): Promise<SyncAttempt> {
  const auth = await getGoogleAuthClient();
  const gmail = google.gmail({ version: "v1", auth });
  const response = await gmail.users.messages.list({
    userId: "me",
    q,
    maxResults
  });

  const ids = (response.data.messages ?? [])
    .map((message) => message.id)
    .filter((id): id is string => Boolean(id));

  return { gmail, query: q, ids };
}

async function chooseQuery(mode: SyncMode): Promise<SyncAttempt> {
  return listMessageIds(QUERY_BY_MODE[mode], MAX_RESULTS_BY_MODE[mode]);
}

async function hasConnectedAccount() {
  const account = await prisma.connectedAccount.findUnique({
    where: { provider: "google" },
    select: { id: true }
  });
  return Boolean(account);
}

export async function syncGmailMessages(options: { mode?: SyncMode } = {}) {
  const mode = options.mode ?? "inbox_recent";
  const connected = await hasConnectedAccount();
  logSync("Gmail sync started");
  logSync("Gmail connected account found", connected);

  let query = QUERY_BY_MODE[mode];
  let fetchedIds = 0;
  let parsedCount = 0;
  let newEmails = 0;
  let updatedEmails = 0;
  let alreadyCached = 0;
  let skipped = 0;
  let error: string | null = null;
  let newestReceivedAt: Date | null = null;
  let oldestReceivedAt: Date | null = null;
  let newestSubject: string | null = null;

  try {
    logSync("Mode/query used", { mode, query, maxResults: MAX_RESULTS_BY_MODE[mode] });
    const attempt = await chooseQuery(mode);
    query = attempt.query;
    const ids = [...new Set(attempt.ids)];
    fetchedIds = ids.length;
    logSync("Fetched Gmail IDs count", fetchedIds);
    logSync("First 5 Gmail IDs", ids.slice(0, 5));

    for (const id of ids) {
      try {
        const response = await attempt.gmail.users.messages.get({
          userId: "me",
          id,
          format: "full"
        });
        const parsed = parseGmailMessage(response.data);
        if (!parsed) {
          skipped += 1;
          logSync("Message skipped because parsing returned null", { id });
          continue;
        }

        parsedCount += 1;
        if (!newestReceivedAt || parsed.receivedAt > newestReceivedAt) {
          newestReceivedAt = parsed.receivedAt;
          newestSubject = parsed.subject;
        }
        if (!oldestReceivedAt || parsed.receivedAt < oldestReceivedAt) {
          oldestReceivedAt = parsed.receivedAt;
        }

        const linksJson = JSON.stringify(parsed.links);
        const existing = await prisma.emailMessage.findUnique({
          where: { gmailMessageId: parsed.gmailMessageId },
          select: {
            id: true,
            gmailThreadId: true,
            rfcMessageId: true,
            referencesHeader: true,
            senderName: true,
            senderEmail: true,
            subject: true,
            snippet: true,
            bodyText: true,
            receivedAt: true,
            isUnread: true,
            hasAttachments: true,
            linksJson: true
          }
        });
        const changed = existing
          ? existing.gmailThreadId !== parsed.gmailThreadId ||
            existing.rfcMessageId !== parsed.rfcMessageId ||
            existing.referencesHeader !== parsed.referencesHeader ||
            existing.senderName !== parsed.senderName ||
            existing.senderEmail !== parsed.senderEmail ||
            existing.subject !== parsed.subject ||
            existing.snippet !== parsed.snippet ||
            existing.bodyText !== parsed.bodyText ||
            existing.receivedAt.getTime() !== parsed.receivedAt.getTime() ||
            existing.isUnread !== parsed.isUnread ||
            existing.hasAttachments !== parsed.hasAttachments ||
            existing.linksJson !== linksJson
          : false;

        await prisma.emailMessage.upsert({
          where: { gmailMessageId: parsed.gmailMessageId },
          update: {
            gmailThreadId: parsed.gmailThreadId,
            rfcMessageId: parsed.rfcMessageId,
            referencesHeader: parsed.referencesHeader,
            senderName: parsed.senderName,
            senderEmail: parsed.senderEmail,
            subject: parsed.subject,
            snippet: parsed.snippet,
            bodyText: parsed.bodyText,
            receivedAt: parsed.receivedAt,
            isUnread: parsed.isUnread,
            hasAttachments: parsed.hasAttachments,
            linksJson
          },
          create: {
            gmailMessageId: parsed.gmailMessageId,
            gmailThreadId: parsed.gmailThreadId,
            rfcMessageId: parsed.rfcMessageId,
            referencesHeader: parsed.referencesHeader,
            senderName: parsed.senderName,
            senderEmail: parsed.senderEmail,
            subject: parsed.subject,
            snippet: parsed.snippet,
            bodyText: parsed.bodyText,
            receivedAt: parsed.receivedAt,
            isUnread: parsed.isUnread,
            hasAttachments: parsed.hasAttachments,
            linksJson,
            state: {
              create: { status: "open" }
            }
          }
        });

        if (existing) {
          if (changed) {
            updatedEmails += 1;
          } else {
            alreadyCached += 1;
          }
        } else {
          newEmails += 1;
        }
      } catch (messageError) {
        skipped += 1;
        logSync("Error while fetching/parsing message", {
          id,
          error: messageError instanceof Error ? messageError.message : "Unknown message error"
        });
      }
    }
  } catch (syncError) {
    error = syncError instanceof Error ? syncError.message : "Gmail sync failed.";
    logSync("Gmail sync failed", error);
  }

  logSync("Parsed messages count", parsedCount);
  logSync("Newest parsed receivedAt", newestReceivedAt?.toISOString() ?? null);
  logSync("Oldest parsed receivedAt", oldestReceivedAt?.toISOString() ?? null);
  logSync("New records created", newEmails);
  logSync("Existing records updated", updatedEmails);
  logSync("Already cached records", alreadyCached);
  logSync("Skipped records", skipped);
  logSync("Sync completed");

  const syncLogId = randomUUID();
  await prisma.$executeRaw`
    INSERT INTO "SyncLog" (
      "id",
      "provider",
      "mode",
      "query",
      "fetched",
      "parsed",
      "created",
      "updated",
      "cached",
      "skipped",
      "newestReceivedAt",
      "oldestReceivedAt",
      "error"
    )
    VALUES (
      ${syncLogId},
      'google',
      ${mode},
      ${query},
      ${fetchedIds},
      ${parsedCount},
      ${newEmails},
      ${updatedEmails},
      ${alreadyCached},
      ${skipped},
      ${newestReceivedAt},
      ${oldestReceivedAt},
      ${error}
    )
  `;
  const [log] = await prisma.$queryRaw<Array<{ createdAt: Date }>>`
    SELECT "createdAt" FROM "SyncLog" WHERE "id" = ${syncLogId} LIMIT 1
  `;

  if (error) {
    throw new Error(error);
  }

  const newestLine =
    newestReceivedAt && newestSubject
      ? ` Newest email: ${newestSubject} - ${newestReceivedAt.toLocaleString()}.`
      : "";
  const message =
    fetchedIds === 0
      ? "No new emails found. Last checked just now."
      : `Synced ${parsedCount} emails. ${newEmails} new, ${updatedEmails} updated, ${alreadyCached} already cached.${newestLine}`;

  return {
    success: true,
    mode,
    query,
    fetchedIds,
    parsed: parsedCount,
    new: newEmails,
    updated: updatedEmails,
    cached: alreadyCached,
    skipped,
    newestReceivedAt: newestReceivedAt?.toISOString() ?? null,
    oldestReceivedAt: oldestReceivedAt?.toISOString() ?? null,
    lastSync: log?.createdAt ? new Date(log.createdAt).toISOString() : new Date().toISOString(),
    message
  };
}
