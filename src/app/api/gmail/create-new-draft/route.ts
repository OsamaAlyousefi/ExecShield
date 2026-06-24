import { google } from "googleapis";
import { NextRequest, NextResponse } from "next/server";
import { getErrorMessage, jsonError } from "@/lib/api/errors";
import { getGoogleAuthClient } from "@/lib/gmail/auth";
import { buildNewEmailRaw } from "@/lib/gmail/parser";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      to?: string;
      subject?: string;
      body?: string;
    };

    if (!body.to?.trim() || !body.subject?.trim() || !body.body?.trim()) {
      return jsonError("To, subject, and body are required.");
    }

    const auth = await getGoogleAuthClient();
    const gmail = google.gmail({ version: "v1", auth });
    const raw = buildNewEmailRaw({
      to: body.to.trim(),
      subject: body.subject.trim(),
      body: body.body.trim()
    });

    const response = await gmail.users.drafts.create({
      userId: "me",
      requestBody: {
        message: { raw }
      }
    });

    return NextResponse.json({
      ok: true,
      gmailDraftId: response.data.id ?? null,
      gmailUrl: "https://mail.google.com/mail/u/0/#drafts"
    });
  } catch (error) {
    return jsonError(getErrorMessage(error, "Draft creation failed."), 500);
  }
}
