import { NextResponse } from "next/server";

export function jsonError(message: string, status = 400) {
  return NextResponse.json({ ok: false, error: message }, { status });
}

export function getErrorMessage(error: unknown, fallback = "Request failed.") {
  return error instanceof Error ? error.message : fallback;
}
