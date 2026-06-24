import { NextResponse } from "next/server";
import { jsonError, getErrorMessage } from "@/lib/api/errors";
import { syncGmailMessages, type SyncMode } from "@/lib/gmail/sync";

const MODES = new Set(["inbox_recent", "unread", "recent30", "recent90", "all_recent", "refresh_latest"]);

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as { mode?: SyncMode };
    const mode = body.mode && MODES.has(body.mode) ? body.mode : "inbox_recent";
    const result = await syncGmailMessages({ mode });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return jsonError(getErrorMessage(error, "Gmail sync failed."), 500);
  }
}
