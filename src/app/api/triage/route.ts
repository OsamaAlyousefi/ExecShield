import { NextRequest, NextResponse } from "next/server";
import { jsonError, getErrorMessage } from "@/lib/api/errors";
import { runTriage } from "@/lib/triage/run";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      emailMessageId?: string;
      force?: boolean;
    };
    const result = await runTriage({
      emailMessageId: body.emailMessageId,
      force: body.force
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return jsonError(getErrorMessage(error, "AI triage failed."), 500);
  }
}
