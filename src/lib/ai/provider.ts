import { GeminiProvider } from "@/lib/ai/gemini";
import { MockProvider } from "@/lib/ai/mock";
import { OpenRouterProvider } from "@/lib/ai/openrouter";
import type { AIProvider, ToolCallingProvider } from "@/lib/ai/types";

export type AIProviderName = "gemini" | "openrouter" | "mock";

export function getAIProviderName(): string {
  return process.env.AI_PROVIDER || "gemini";
}

export function getAIModelName(): string {
  const provider = getAIProviderName();
  if (provider === "gemini") return process.env.GEMINI_MODEL || "";
  if (provider === "openrouter") return process.env.OPENROUTER_MODEL || "";
  if (provider === "mock") return "local rules";
  return "";
}

/** Model used for the agentic tool-calling loop (separate from bulk triage). */
export function getAssistantModelName(): string {
  if (getAIProviderName() === "openrouter") {
    return process.env.ASSISTANT_MODEL?.trim() || process.env.OPENROUTER_MODEL || "";
  }
  return getAIModelName();
}

export function isAIProviderConfigured() {
  const provider = getAIProviderName();
  if (provider === "gemini") {
    return Boolean(process.env.GEMINI_API_KEY?.trim() && process.env.GEMINI_MODEL?.trim());
  }
  if (provider === "openrouter") {
    return Boolean(process.env.OPENROUTER_API_KEY?.trim() && process.env.OPENROUTER_MODEL?.trim());
  }
  if (provider === "mock") return true;
  return false;
}

export function getAIProvider(): AIProvider {
  const provider = getAIProviderName();

  switch (provider) {
    case "gemini":
      return new GeminiProvider();
    case "openrouter":
      return new OpenRouterProvider();
    case "mock":
      return new MockProvider();
    // Add providers such as "groq" here without changing callers.
    default:
      throw new Error(`Unsupported AI_PROVIDER: ${provider}`);
  }
}

/**
 * Returns a provider capable of structured tool calling for the agent loop.
 * Only OpenRouter implements this today; surface a clear, actionable error
 * otherwise instead of failing deep inside the loop.
 */
export function getToolCallingProvider(): ToolCallingProvider {
  const provider = getAIProviderName();
  if (provider === "openrouter") {
    return new OpenRouterProvider();
  }
  throw new Error(
    `The assistant agent requires AI_PROVIDER="openrouter" with a tool-calling model (set ASSISTANT_MODEL). Current provider: "${provider}".`
  );
}
