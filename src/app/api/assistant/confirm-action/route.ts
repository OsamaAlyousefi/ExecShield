import { NextRequest, NextResponse } from "next/server";
import { getErrorMessage, jsonError } from "@/lib/api/errors";
import { createGmailDraft } from "@/lib/assistant/tools";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      action?: string;
      data?: {
        to?: string;
        subject?: string;
        body?: string;
        threadId?: string | null;
        emailMessageId?: string | null;
      };
    };

    if (body.action !== "create_gmail_draft") {
      return jsonError("Unsupported assistant action.");
    }
    if (!body.data?.to?.trim() || !body.data.subject?.trim() || !body.data.body?.trim()) {
      return jsonError("Draft preview is missing to, subject, or body.");
    }

    const gmailDraftId = await createGmailDraft({
      to: body.data.to.trim(),
      subject: body.data.subject.trim(),
      body: body.data.body.trim(),
      threadId: body.data.threadId ?? null,
      emailMessageId: body.data.emailMessageId ?? null
    });

    return NextResponse.json({
      ok: true,
      gmailDraftId,
      gmailUrl: "https://mail.google.com/mail/u/0/#drafts",
      message: "Gmail draft created."
    });
  } catch (error) {
    return jsonError(getErrorMessage(error, "Assistant action failed."), 500);
  }
}
