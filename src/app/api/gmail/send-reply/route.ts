import { NextRequest, NextResponse } from "next/server";
import { jsonError } from "@/lib/api/errors";
import { getSendErrorMessage, sendGmailMessage } from "@/lib/gmail/send";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      emailMessageId?: string | null;
      to?: string | null;
      subject?: string | null;
      body?: string | null;
      threadId?: string | null;
    };

    if (!body.to?.trim()) return jsonError("Recipient is required.", 400);
    if (!body.subject?.trim()) return jsonError("Subject is required.", 400);
    if (!body.body?.trim()) return jsonError("Body is required.", 400);

    const result = await sendGmailMessage(body);
    return NextResponse.json({
      ok: true,
      ...result
    });
  } catch (error) {
    return jsonError(getSendErrorMessage(error), 500);
  }
}
