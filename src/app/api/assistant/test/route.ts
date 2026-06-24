import { NextResponse } from "next/server";
import { getAIProvider } from "@/lib/ai/provider";
import { getErrorMessage } from "@/lib/api/errors";
import {
  classifyAssistantError,
  recordAssistantFailure,
  recordAssistantSuccess
} from "@/lib/assistant/diagnostics";
import { getAIModelName, getAIProviderName } from "@/lib/ai/provider";

export async function POST() {
  const providerName = getAIProviderName();
  const model = getAIModelName();

  try {
    console.info("[assistant-test] Assistant provider:", providerName);
    console.info("[assistant-test] Assistant model:", model);
    console.info("[assistant-test] Assistant request started");
    const provider = getAIProvider();
    const intent = await provider.routeAssistantIntent({
      message: 'Return JSON: {"type":"answer","message":"ok"}',
      context: { test: true, includesEmailContent: false }
    });
    console.info("[assistant-test] Assistant AI response received");
    console.info("[assistant-test] Assistant JSON parse success");
    await recordAssistantSuccess();

    return NextResponse.json({
      ok: true,
      provider: providerName,
      model,
      intent,
      message: "Assistant AI test succeeded."
    });
  } catch (error) {
    console.info("[assistant-test] Assistant JSON parse failure or provider failure");
    await recordAssistantFailure(error);
    const classified = classifyAssistantError(error);
    return NextResponse.json(
      {
        ok: false,
        provider: providerName,
        model,
        error: classified.message,
        category: classified.category,
        status: classified.status,
        detail: getErrorMessage(error, "Assistant AI test failed.")
      },
      { status: 200 }
    );
  }
}
