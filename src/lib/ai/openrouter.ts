import { AIProviderError } from "@/lib/ai/errors";
import { parseStrictJsonArray, parseStrictJsonObject } from "@/lib/ai/json";
import { compactEmail, normalizeReply, normalizeTriageResult } from "@/lib/ai/normalizers";
import {
  ASSISTANT_INTENT_PROMPT,
  COMPOSE_EMAIL_PROMPT,
  DRAFT_REPLY_PROMPT,
  TRIAGE_SYSTEM_PROMPT
} from "@/lib/ai/prompts";
import { normalizeAssistantIntent } from "@/lib/assistant/intent";
import type {
  AgentCompletion,
  AIProvider,
  AssistantIntent,
  AssistantIntentInput,
  ComposeEmailInput,
  ComposeEmailResult,
  DraftReplyInput,
  ReplyVariant,
  RunAgentChatInput,
  ToolCallingProvider,
  TriageEmailInput,
  TriageEmailResult
} from "@/lib/ai/types";

type OpenRouterToolCall = {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
};

type OpenRouterResponse = {
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
      tool_calls?: OpenRouterToolCall[];
    };
    finish_reason?: string;
  }>;
  error?: {
    message?: string;
    code?: number | string;
    metadata?: unknown;
  };
};

type OpenRouterMessageContent = NonNullable<
  NonNullable<OpenRouterResponse["choices"]>[number]["message"]
>["content"];

const OPENROUTER_ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

function mapOpenRouterError(status: number, message: string) {
  const lower = message.toLowerCase();

  if (status === 401) {
    return "OpenRouter API key is invalid or missing.";
  }

  if (status === 402 || /payment|credits?|insufficient|balance/.test(lower)) {
    return "OpenRouter credits are required for this model. Use a free model or add credits.";
  }

  if (status === 429 || /rate limit|too many requests/.test(lower)) {
    return "OpenRouter rate limit reached. Try again later or switch model.";
  }

  if (/model.*(unavailable|not found|invalid)|no endpoints found|provider.*unavailable/.test(lower)) {
    return "Selected OpenRouter model is unavailable. Change OPENROUTER_MODEL.";
  }

  return message || "OpenRouter API request failed.";
}

function getContentText(content: OpenRouterMessageContent) {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => part.text ?? "")
      .join("")
      .trim();
  }
  return "";
}

export class OpenRouterProvider implements AIProvider, ToolCallingProvider {
  private apiKey: string;
  private model: string;
  private assistantModel: string;
  private siteUrl: string;
  private appName: string;

  constructor() {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      throw new AIProviderError("OpenRouter API key is invalid or missing.");
    }
    const model = process.env.OPENROUTER_MODEL;
    if (!model) {
      throw new AIProviderError("Selected OpenRouter model is unavailable. Change OPENROUTER_MODEL.");
    }

    this.apiKey = apiKey;
    this.model = model;
    // The agent orchestration layer needs strong, reliable tool calling and is
    // configured separately from the bulk triage model. Falls back to the
    // triage model if ASSISTANT_MODEL is not set.
    this.assistantModel = process.env.ASSISTANT_MODEL?.trim() || model;
    this.siteUrl = process.env.OPENROUTER_SITE_URL || "http://localhost:3000";
    this.appName = process.env.OPENROUTER_APP_NAME || "ExecShield";
  }

  async triageEmails(input: TriageEmailInput[]): Promise<TriageEmailResult[]> {
    const text = await this.chat(
      TRIAGE_SYSTEM_PROMPT,
      ["Emails:", JSON.stringify(input.map(compactEmail), null, 2)].join("\n\n")
    );

    try {
      return parseStrictJsonArray<Partial<TriageEmailResult>>(text).map(normalizeTriageResult);
    } catch (error) {
      throw new AIProviderError(
        error instanceof Error ? error.message : "OpenRouter returned invalid JSON."
      );
    }
  }

  async draftReplies(input: DraftReplyInput): Promise<ReplyVariant[]> {
    const text = await this.chat(
      DRAFT_REPLY_PROMPT,
      [
        "Email and triage context:",
        JSON.stringify(
          {
            ...input,
            bodyText: input.bodyText?.slice(0, 5000) ?? null
          },
          null,
          2
        )
      ].join("\n\n")
    );

    try {
      return parseStrictJsonArray<Partial<ReplyVariant>>(text)
        .map(normalizeReply)
        .filter((reply) => reply.body.length > 0)
        .slice(0, 3);
    } catch (error) {
      throw new AIProviderError(
        error instanceof Error ? error.message : "OpenRouter returned invalid JSON."
      );
    }
  }

  async composeEmail(input: ComposeEmailInput): Promise<ComposeEmailResult> {
    const text = await this.chat(
      COMPOSE_EMAIL_PROMPT,
      ["Compose request:", JSON.stringify(input, null, 2)].join("\n\n")
    );

    try {
      const parsed = parseStrictJsonObject<Partial<ComposeEmailResult>>(text);
      return {
        to: parsed.to ? String(parsed.to) : input.to?.trim() || null,
        subject: String(parsed.subject || input.subject || "New message").trim(),
        body: String(parsed.body || "").trim()
      };
    } catch (error) {
      throw new AIProviderError(
        error instanceof Error ? error.message : "OpenRouter returned invalid JSON."
      );
    }
  }

  async routeAssistantIntent(input: AssistantIntentInput): Promise<AssistantIntent> {
    const text = await this.chat(
      ASSISTANT_INTENT_PROMPT,
      ["Inbox context and user message:", JSON.stringify(input, null, 2)].join("\n\n")
    );

    try {
      const parsed = parseStrictJsonObject<Partial<AssistantIntent>>(text);
      return normalizeAssistantIntent(parsed, input.message);
    } catch (error) {
      throw new AIProviderError(
        error instanceof Error ? error.message : "OpenRouter returned invalid JSON."
      );
    }
  }

  async runAgentChat({ messages, tools }: RunAgentChatInput): Promise<AgentCompletion> {
    const response = await fetch(OPENROUTER_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": this.siteUrl,
        "X-Title": this.appName,
        "X-OpenRouter-Title": this.appName
      },
      body: JSON.stringify({
        model: this.assistantModel,
        messages,
        tools,
        tool_choice: "auto",
        temperature: 0.1,
        parallel_tool_calls: true,
        // Cap output so OpenRouter does not reserve credit for the model's full
        // max-completion size. Keeps each turn affordable and fast.
        max_tokens: Number(process.env.ASSISTANT_MAX_TOKENS) || 1500
      })
    });

    const data = (await response.json().catch(() => ({}))) as OpenRouterResponse;

    if (!response.ok) {
      const rawMessage = data.error?.message ?? "OpenRouter API request failed.";
      throw new AIProviderError(mapOpenRouterError(response.status, rawMessage), {
        status: response.status,
        code: data.error?.code ? String(data.error.code) : undefined
      });
    }

    const message = data.choices?.[0]?.message;
    const toolCalls = (message?.tool_calls ?? [])
      .filter((call) => call.function?.name)
      .map((call, index) => ({
        id: call.id || `call_${index}`,
        name: call.function?.name ?? "",
        arguments: call.function?.arguments ?? "{}"
      }));

    return {
      content: getContentText(message?.content) || null,
      toolCalls
    };
  }

  private async chat(systemPrompt: string, userPrompt: string) {
    const response = await fetch(OPENROUTER_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": this.siteUrl,
        "X-Title": this.appName,
        "X-OpenRouter-Title": this.appName
      },
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ],
        temperature: 0.2
      })
    });

    const data = (await response.json().catch(() => ({}))) as OpenRouterResponse;
    const rawMessage = data.error?.message ?? "OpenRouter API request failed.";

    if (!response.ok) {
      throw new AIProviderError(mapOpenRouterError(response.status, rawMessage), {
        status: response.status,
        code: data.error?.code ? String(data.error.code) : undefined
      });
    }

    const text = getContentText(data.choices?.[0]?.message?.content);
    if (!text) {
      throw new AIProviderError("OpenRouter returned an empty response.");
    }

    return text;
  }
}
