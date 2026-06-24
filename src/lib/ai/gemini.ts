import {
  ASSISTANT_INTENT_PROMPT,
  COMPOSE_EMAIL_PROMPT,
  DRAFT_REPLY_PROMPT,
  TRIAGE_SYSTEM_PROMPT
} from "@/lib/ai/prompts";
import { AIProviderError, AI_QUOTA_MESSAGE, isQuotaError } from "@/lib/ai/errors";
import { parseStrictJsonArray, parseStrictJsonObject } from "@/lib/ai/json";
import { normalizeAssistantIntent } from "@/lib/assistant/intent";
import { compactEmail, normalizeReply, normalizeTriageResult } from "@/lib/ai/normalizers";
import type {
  AIProvider,
  AssistantIntent,
  AssistantIntentInput,
  ComposeEmailInput,
  ComposeEmailResult,
  DraftReplyInput,
  ReplyVariant,
  TriageEmailInput,
  TriageEmailResult
} from "@/lib/ai/types";

type GeminiResponse = {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: {
    message?: string;
    code?: number;
    status?: string;
  };
};

export class GeminiProvider implements AIProvider {
  private apiKey: string;
  private model: string;

  constructor() {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is required for AI triage.");
    }
    const model = process.env.GEMINI_MODEL;
    if (!model) {
      throw new Error("GEMINI_MODEL is required for Gemini.");
    }
    this.apiKey = apiKey;
    this.model = model;
  }

  async triageEmails(input: TriageEmailInput[]): Promise<TriageEmailResult[]> {
    const text = await this.generate([
      TRIAGE_SYSTEM_PROMPT,
      "Emails:",
      JSON.stringify(input.map(compactEmail), null, 2)
    ].join("\n\n"));

    return parseStrictJsonArray<Partial<TriageEmailResult>>(text).map(normalizeTriageResult);
  }

  async draftReplies(input: DraftReplyInput): Promise<ReplyVariant[]> {
    const text = await this.generate([
      DRAFT_REPLY_PROMPT,
      "Email and triage context:",
      JSON.stringify(
        {
          ...input,
          bodyText: input.bodyText?.slice(0, 5000) ?? null
        },
        null,
        2
      )
    ].join("\n\n"));

    return parseStrictJsonArray<Partial<ReplyVariant>>(text)
      .map(normalizeReply)
      .filter((reply) => reply.body.length > 0)
      .slice(0, 3);
  }

  async composeEmail(input: ComposeEmailInput): Promise<ComposeEmailResult> {
    const text = await this.generate([
      COMPOSE_EMAIL_PROMPT,
      "Compose request:",
      JSON.stringify(input, null, 2)
    ].join("\n\n"));

    const parsed = parseStrictJsonObject<Partial<ComposeEmailResult>>(text);
    return {
      to: parsed.to ? String(parsed.to) : input.to?.trim() || null,
      subject: String(parsed.subject || input.subject || "New message").trim(),
      body: String(parsed.body || "").trim()
    };
  }

  async routeAssistantIntent(input: AssistantIntentInput): Promise<AssistantIntent> {
    const text = await this.generate([
      ASSISTANT_INTENT_PROMPT,
      "Inbox context and user message:",
      JSON.stringify(input, null, 2)
    ].join("\n\n"));
    const parsed = parseStrictJsonObject<Partial<AssistantIntent>>(text);
    return normalizeAssistantIntent(parsed, input.message);
  }

  private async generate(prompt: string) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.model
    )}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: prompt }]
          }
        ],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json"
        }
      })
    });

    const data = (await response.json()) as GeminiResponse;
    if (!response.ok) {
      const message = data.error?.message ?? "Gemini API request failed.";
      if (isQuotaError(response.status, message)) {
        throw new AIProviderError(AI_QUOTA_MESSAGE, {
          status: response.status,
          code: data.error?.status
        });
      }
      throw new AIProviderError(message, {
        status: response.status,
        code: data.error?.status
      });
    }

    const text = data.candidates?.[0]?.content?.parts
      ?.map((part) => part.text ?? "")
      .join("")
      .trim();

    if (!text) {
      throw new Error("Gemini returned an empty response.");
    }

    return text;
  }
}
