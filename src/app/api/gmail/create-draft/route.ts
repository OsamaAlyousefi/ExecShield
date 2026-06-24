import { google } from "googleapis";
import { NextRequest, NextResponse } from "next/server";
import { jsonError, getErrorMessage } from "@/lib/api/errors";
import { prisma } from "@/lib/db/prisma";
import { getGoogleAuthClient } from "@/lib/gmail/auth";
import { buildReplyRaw } from "@/lib/gmail/parser";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      emailMessageId?: string;
      body?: string;
      replyDraftId?: string;
    };
    if (!body.emailMessageId || !body.body?.trim()) {
      return jsonError("emailMessageId and body are required.");
    }

    const email = await prisma.emailMessage.findUnique({
      where: { id: body.emailMessageId }
    });
    if (!email) return jsonError("Email not found.", 404);
    if (!email.senderEmail) return jsonError("Original sender email is missing.");

    const auth = await getGoogleAuthClient();
    const gmail = google.gmail({ version: "v1", auth });
    const raw = buildReplyRaw({
      to: email.senderEmail,
      subject: email.subject ?? "",
      body: body.body,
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

    const gmailDraftId = response.data.id ?? null;
    const draft = body.replyDraftId
      ? await prisma.replyDraft.update({
          where: { id: body.replyDraftId },
          data: {
            body: body.body,
            selected: true,
            gmailDraftId,
            status: "gmail_draft_created"
          }
        })
      : await prisma.replyDraft.create({
          data: {
            emailMessageId: email.id,
            label: "Gmail draft",
            body: body.body,
            selected: true,
            gmailDraftId,
            status: "gmail_draft_created"
          }
        });

    await prisma.messageState.upsert({
      where: { emailMessageId: email.id },
      update: { status: "draft_created" },
      create: { emailMessageId: email.id, status: "draft_created" }
    });

    return NextResponse.json({
      ok: true,
      draft,
      gmailDraftId,
      gmailUrl: "https://mail.google.com/mail/u/0/#drafts"
    });
  } catch (error) {
    return jsonError(getErrorMessage(error, "Draft creation failed."), 500);
  }
}
