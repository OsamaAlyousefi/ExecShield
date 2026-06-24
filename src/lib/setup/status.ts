import { prisma } from "@/lib/db/prisma";
import { getAIModelName, getAIProviderName, isAIProviderConfigured } from "@/lib/ai/provider";
import { readAssistantDiagnostics, type AssistantDiagnostics } from "@/lib/assistant/diagnostics";

export const GOOGLE_ENV_KEYS = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
  "TOKEN_ENCRYPTION_KEY"
] as const;

export const GEMINI_ENV_KEYS = ["GEMINI_API_KEY", "GEMINI_MODEL"] as const;
export const OPENROUTER_ENV_KEYS = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL"] as const;

export type EnvKey =
  | (typeof GOOGLE_ENV_KEYS)[number]
  | (typeof GEMINI_ENV_KEYS)[number]
  | (typeof OPENROUTER_ENV_KEYS)[number];

type RawSyncLog = {
  id: string;
  mode: string | null;
  query: string | null;
  fetched: number;
  parsed: number;
  created: number;
  updated: number;
  cached: number;
  skipped: number;
  newestReceivedAt: Date | string | null;
  oldestReceivedAt: Date | string | null;
  error: string | null;
  createdAt: Date | string;
};

export type SetupStatus = {
  google: Record<(typeof GOOGLE_ENV_KEYS)[number], boolean>;
  gemini: Record<(typeof GEMINI_ENV_KEYS)[number], boolean>;
  openrouter: Record<(typeof OPENROUTER_ENV_KEYS)[number], boolean>;
  missingGoogle: string[];
  missingGemini: string[];
  missingOpenRouter: string[];
  database: {
    sqliteConnected: boolean;
    prismaWorking: boolean;
    error: string | null;
  };
  gmail: {
    connected: boolean;
    lastSyncAt: string | null;
  };
  sync: {
    mode: string | null;
    lastQuery: string | null;
    fetched: number;
    parsed: number;
    created: number;
    updated: number;
    cached: number;
    skipped: number;
    newestReceivedAt: string | null;
    oldestReceivedAt: string | null;
    error: string | null;
    createdAt: string | null;
  };
  recentSyncLogs: Array<{
    id: string;
    mode: string | null;
    query: string | null;
    fetched: number;
    parsed: number;
    created: number;
    updated: number;
    cached: number;
    skipped: number;
    newestReceivedAt: string | null;
    oldestReceivedAt: string | null;
    error: string | null;
    createdAt: string;
  }>;
  ai: {
    provider: string;
    configured: boolean;
    model: string;
    lastError: string | null;
  };
  assistant: AssistantDiagnostics;
};

function isConfigured(key: string) {
  return Boolean(process.env[key]?.trim());
}

function isLegacyGeminiError(message: string | null) {
  return Boolean(
    message &&
      /gemini|generativelanguage|google\.dev\/gemini|generate_content_free_tier/i.test(message)
  );
}

function dateToIso(value: Date | string | null | undefined) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function getGoogleEnvStatus() {
  const google = Object.fromEntries(
    GOOGLE_ENV_KEYS.map((key) => [key, isConfigured(key)])
  ) as SetupStatus["google"];
  const missingGoogle = GOOGLE_ENV_KEYS.filter((key) => !google[key]);

  return { google, missingGoogle };
}

export function getGeminiEnvStatus() {
  const gemini = Object.fromEntries(
    GEMINI_ENV_KEYS.map((key) => [key, isConfigured(key)])
  ) as SetupStatus["gemini"];
  const missingGemini = GEMINI_ENV_KEYS.filter((key) => !gemini[key]);

  return { gemini, missingGemini };
}

export function getOpenRouterEnvStatus() {
  const openrouter = Object.fromEntries(
    OPENROUTER_ENV_KEYS.map((key) => [key, isConfigured(key)])
  ) as SetupStatus["openrouter"];
  const missingOpenRouter = OPENROUTER_ENV_KEYS.filter((key) => !openrouter[key]);

  return { openrouter, missingOpenRouter };
}

export function getMissingEnvMessage(keys: string[]) {
  return `Missing environment variables:\n${keys.map((key) => `- ${key}`).join("\n")}`;
}

export async function getSetupStatus(): Promise<SetupStatus> {
  const { google, missingGoogle } = getGoogleEnvStatus();
  const { gemini, missingGemini: rawMissingGemini } = getGeminiEnvStatus();
  const { openrouter, missingOpenRouter: rawMissingOpenRouter } = getOpenRouterEnvStatus();
  const providerName = getAIProviderName();
  const missingGemini = providerName === "gemini" ? rawMissingGemini : [];
  const missingOpenRouter = providerName === "openrouter" ? rawMissingOpenRouter : [];
  const assistant = await readAssistantDiagnostics();

  let prismaWorking = false;
  let sqliteConnected = false;
  let databaseError: string | null = null;
  let connected = false;
  let lastSyncAt: string | null = null;
  let sync: SetupStatus["sync"] = {
    mode: null,
    lastQuery: null,
    fetched: 0,
    parsed: 0,
    created: 0,
    updated: 0,
    cached: 0,
    skipped: 0,
    newestReceivedAt: null,
    oldestReceivedAt: null,
    error: null,
    createdAt: null
  };
  let recentSyncLogs: SetupStatus["recentSyncLogs"] = [];
  let aiLastError: string | null = null;

  try {
    await prisma.$queryRaw`SELECT 1`;
    prismaWorking = true;
    sqliteConnected = true;

    const [account, lastMessage, latestReceivedMessage, lastSyncRows, lastSyncLogs, lastAiFailure] = await Promise.all([
      prisma.connectedAccount.findUnique({
        where: { provider: "google" },
        select: { id: true }
      }),
      prisma.emailMessage.findFirst({
        orderBy: { updatedAt: "desc" },
        select: { updatedAt: true }
      }),
      prisma.emailMessage.findFirst({
        orderBy: { receivedAt: "desc" },
        select: { receivedAt: true }
      }),
      prisma.$queryRaw<RawSyncLog[]>`
        SELECT
          "id",
          "mode",
          "query",
          "fetched",
          "parsed",
          "created",
          "updated",
          "cached",
          "skipped",
          "newestReceivedAt",
          "oldestReceivedAt",
          "error",
          "createdAt"
        FROM "SyncLog"
        WHERE "provider" = 'google'
        ORDER BY "createdAt" DESC
        LIMIT 1
      `,
      prisma.$queryRaw<RawSyncLog[]>`
        SELECT
          "id",
          "mode",
          "query",
          "fetched",
          "parsed",
          "created",
          "updated",
          "cached",
          "skipped",
          "newestReceivedAt",
          "oldestReceivedAt",
          "error",
          "createdAt"
        FROM "SyncLog"
        WHERE "provider" = 'google'
        ORDER BY "createdAt" DESC
        LIMIT 5
      `,
      prisma.emailTriage.findFirst({
        where: {
          status: "failed",
          errorMessage: { not: null }
        },
        orderBy: { updatedAt: "desc" },
        select: { errorMessage: true }
      })
    ]);
    connected = Boolean(account);
    const lastSync = lastSyncRows[0];
    lastSyncAt = latestReceivedMessage?.receivedAt.toISOString() ?? lastMessage?.updatedAt.toISOString() ?? null;
    sync = {
      mode: lastSync?.mode ?? null,
      lastQuery: lastSync?.query ?? null,
      fetched: lastSync?.fetched ?? 0,
      parsed: lastSync?.parsed ?? 0,
      created: lastSync?.created ?? 0,
      updated: lastSync?.updated ?? 0,
      cached: lastSync?.cached ?? 0,
      skipped: lastSync?.skipped ?? 0,
      newestReceivedAt: dateToIso(lastSync?.newestReceivedAt),
      oldestReceivedAt: dateToIso(lastSync?.oldestReceivedAt),
      error: lastSync?.error ?? null,
      createdAt: dateToIso(lastSync?.createdAt)
    };
    recentSyncLogs = lastSyncLogs.map((item) => ({
      id: item.id,
      mode: item.mode,
      query: item.query,
      fetched: item.fetched,
      parsed: item.parsed,
      created: item.created,
      updated: item.updated,
      cached: item.cached,
      skipped: item.skipped,
      newestReceivedAt: dateToIso(item.newestReceivedAt),
      oldestReceivedAt: dateToIso(item.oldestReceivedAt),
      error: item.error,
      createdAt: dateToIso(item.createdAt) ?? new Date().toISOString()
    }));
    aiLastError = lastAiFailure?.errorMessage ?? null;
    if (providerName !== "gemini" && isLegacyGeminiError(aiLastError)) {
      aiLastError = null;
    }
  } catch (error) {
    databaseError = error instanceof Error ? error.message : "Database check failed.";
  }

  return {
    google,
    gemini,
    openrouter,
    missingGoogle,
    missingGemini,
    missingOpenRouter,
    database: {
      sqliteConnected,
      prismaWorking,
      error: databaseError
    },
    gmail: {
      connected,
      lastSyncAt
    },
    sync,
    recentSyncLogs,
    ai: {
      provider: providerName,
      configured: isAIProviderConfigured(),
      model: getAIModelName(),
      lastError: aiLastError
    },
    assistant
  };
}
