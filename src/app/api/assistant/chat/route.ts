import { NextRequest, NextResponse } from "next/server";
import { getErrorMessage, jsonError } from "@/lib/api/errors";
import {
  runAssistantEngine,
  type AssistantSessionState
} from "@/lib/assistant/engine";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      message?: string;
      selectedEmailId?: string | null;
      sessionState?: AssistantSessionState | null;
      history?: Array<{ role?: string; content?: string }> | null;
    };
    const message = body.message?.trim();
    if (!message) return jsonError("Message is required.");

    const history = (body.history ?? [])
      .filter((turn): turn is { role: "user" | "assistant"; content: string } =>
        (turn?.role === "user" || turn?.role === "assistant") && typeof turn?.content === "string"
      )
      .slice(-10);

    const response = await runAssistantEngine({
      message,
      selectedEmailId: body.selectedEmailId ?? body.sessionState?.selectedEmailId ?? null,
      sessionState: body.sessionState ?? null,
      history
    });

    return NextResponse.json({ ok: true, ...response });
  } catch (error) {
    console.error("[assistant-chat]", getErrorMessage(error, "Assistant request failed."));
    return NextResponse.json({
      ok: true,
      type: "answer",
      message: "I could not complete that assistant request. Try selecting an email or asking for a specific action."
    });
  }
}
