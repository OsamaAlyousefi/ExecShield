import { NextRequest, NextResponse } from "next/server";
import { debugAssistantSearch } from "@/lib/assistant/search-tools";

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as { query?: string };
  const query = body.query?.trim() || "Do I have a meeting today?";
  const debug = await debugAssistantSearch(query);

  return NextResponse.json({
    ok: true,
    query,
    ...debug
  });
}
