import { google } from "googleapis";
import { prisma } from "@/lib/db/prisma";
import { getGoogleAuthClient } from "@/lib/gmail/auth";
import { buildNewEmailRaw, buildReplyRaw } from "@/lib/gmail/parser";

export type SendGmailMessageInput = {
  emailMessageId?: string | null;
  to?: string | null;
  subject?: string | null;
  body?: string | null;
  threadId?: string | null;
};

export function isMissingSendPermission(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /insufficient|permission|scope|forbidden|unauthorized|gmail\.send/i.test(message);
}

export function getSendErrorMessage(error: unknown) {
  if (isMissingSendPermission(error)) {
    return "Gmail send permission is missing. Disconnect and reconnect Gmail to approve sending.";
  }
  return error instanceof Error ? error.message : "Send failed. Try again.";
}

export async function sendGmailMessage(input: SendGmailMessageInput) {
  const to = input.to?.trim();
  const subject = input.subject?.trim();
  const text = input.body?.trim();

  if (!to) throw new Error("Recipient is required.");
  if (!subject) throw new Error("Subject is required.");
  if (!text) throw new Error("Body is required.");

  const email = input.emailMessageId
    ? await prisma.emailMessage.findUnique({
        where: { id: input.emailMessageId }
      })
    : null;

  const auth = await getGoogleAuthClient();
  const gmail = google.gmail({ version: "v1", auth });
  const raw = email
    ? buildReplyRaw({
        to,
        subject,
        body: text,
        rfcMessageId: email.rfcMessageId,
        referencesHeader: email.referencesHeader
      })
    : buildNewEmailRaw({ to, subject, body: text });

  const sent = await gmail.users.messages.send({
    userId: "me",
    requestBody: {
      raw,
      threadId: input.threadId ?? email?.gmailThreadId ?? undefined
    }
  });

  if (email) {
    await prisma.replyDraft.create({
      data: {
        emailMessageId: email.id,
        label: "Sent reply",
        body: text,
        gmailDraftId: null,
        status: "sent",
        selected: true
      }
    });

    await prisma.messageState.upsert({
      where: { emailMessageId: email.id },
      update: { status: "sent" },
      create: { emailMessageId: email.id, status: "sent" }
    });
  }

  return {
    message: "Email sent.",
    sentMessageId: sent.data.id ?? null
  };
}
