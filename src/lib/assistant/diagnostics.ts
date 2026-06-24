import { promises as fs } from "fs";
import path from "path";
import { getAIModelName, getAIProviderName } from "@/lib/ai/provider";
import { AIProviderError } from "@/lib/ai/errors";

export type AssistantDiagnosticStatus = "never_run" | "success" | "failed";

export type AssistantDiagnostics = {
  provider: string;
  model: string;
  status: AssistantDiagnosticStatus;
  error: string | null;
  category: string | null;
  httpStatus: number | null;
  updatedAt: string | null;
};

const DIAGNOSTICS_FILE = path.join(process.cwd(), ".assistant-diagnostics.json");

function baseDiagnostics(): AssistantDiagnostics {
  return {
    provider: getAIProviderName(),
    model: getAIModelName(),
    status: "never_run",
    error: null,
    category: null,
    httpStatus: null,
    updatedAt: null
  };
}

export function classifyAssistantError(error: unknown) {
  const message = error instanceof Error ? error.message : "Assistant request failed.";
  const status = error instanceof AIProviderError ? error.status ?? null : null;
  const lower = message.toLowerCase();

  if (status === 401 || /invalid.*api key|missing.*api key|unauthorized/.test(lower)) {
    return { category: "invalid_api_key", message: "Invalid or missing API key", status };
  }
  if (status === 402 || /credits?|payment|balance|insufficient/.test(lower)) {
    return { category: "credits_required", message: "Credits/payment required", status };
  }
  if (status === 429 || /rate limit|too many requests/.test(lower)) {
    return { category: "rate_limit", message: "Rate limit reached", status };
  }
  if (status === 404 || /model.*(unavailable|not found|invalid)|no endpoints found/.test(lower)) {
    return { category: "model_unavailable", message: "Model unavailable or invalid model slug", status };
  }
  if (/json|object|strict|parse/.test(lower)) {
    return { category: "invalid_json", message: "Model did not follow required JSON format", status };
  }
  if (/fetch failed|network|econn|etimedout|enotfound|request failed/.test(lower)) {
    return { category: "network_error", message: "Network request failed", status };
  }

  return {
    category: "assistant_error",
    message: message.slice(0, 180),
    status
  };
}

export async function readAssistantDiagnostics(): Promise<AssistantDiagnostics> {
  try {
    const raw = await fs.readFile(DIAGNOSTICS_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<AssistantDiagnostics>;
    return { ...baseDiagnostics(), ...parsed, provider: getAIProviderName(), model: getAIModelName() };
  } catch {
    return baseDiagnostics();
  }
}

export async function recordAssistantSuccess() {
  const diagnostics: AssistantDiagnostics = {
    ...baseDiagnostics(),
    status: "success",
    updatedAt: new Date().toISOString()
  };
  await fs.writeFile(DIAGNOSTICS_FILE, JSON.stringify(diagnostics, null, 2));
  return diagnostics;
}

export async function recordAssistantFailure(error: unknown) {
  const classified = classifyAssistantError(error);
  const diagnostics: AssistantDiagnostics = {
    ...baseDiagnostics(),
    status: "failed",
    error: classified.message,
    category: classified.category,
    httpStatus: classified.status,
    updatedAt: new Date().toISOString()
  };
  await fs.writeFile(DIAGNOSTICS_FILE, JSON.stringify(diagnostics, null, 2));
  return diagnostics;
}
