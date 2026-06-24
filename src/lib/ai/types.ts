export type TriageEmailInput = {
  id: string;
  sender: string | null;
  subject: string | null;
  snippet: string | null;
  bodyText: string | null;
  receivedAt: string;
  hasAttachments: boolean;
  links: string[];
};

export type TriageEmailResult = {
  id: string;
  priority: number;
  bucket: "decide_now" | "delegate" | "fyi" | "can_wait";
  primaryLabel: string;
  secondaryLabels: string[];
  summary: string;
  action: string;
  delegateTo: string | null;
  priorityReason: string;
  riskLevel: "low" | "medium" | "high";
  riskReason: string;
  riskSignals: string[];
  tasks: string[];
  followUp: {
    needed: boolean;
    suggestedDateText: string | null;
    reason: string | null;
  };
};

export type DraftReplyInput = {
  sender: string | null;
  subject: string | null;
  bodyText: string | null;
  summary?: string | null;
  action?: string | null;
  riskLevel?: string | null;
  riskReason?: string | null;
  instruction?: string | null;
};

export type ReplyVariant = {
  label: string;
  body: string;
};

export type ComposeEmailInput = {
  instruction: string;
  to?: string | null;
  subject?: string | null;
};

export type ComposeEmailResult = {
  to: string | null;
  subject: string;
  body: string;
};

export type AssistantIntent =
  | {
      type: "answer";
      message: string;
    }
  | {
      type: "search_emails";
      query: string;
    }
  | {
      type: "summarize_selected_email";
    }
  | {
      type: "summarize_email";
      emailMessageId?: string;
    }
  | {
      type: "draft_reply";
      emailMessageId?: string;
      instruction: string;
    }
  | {
      type: "compose_new_email";
      to?: string;
      subject?: string;
      instruction: string;
    }
  | {
      type: "clarification";
      message: string;
    }
  | {
      type: "calendar_not_available";
      message: string;
    };

export type AssistantIntentInput = {
  message: string;
  context: unknown;
};

export interface AIProvider {
  triageEmails(input: TriageEmailInput[]): Promise<TriageEmailResult[]>;
  draftReplies(input: DraftReplyInput): Promise<ReplyVariant[]>;
  composeEmail(input: ComposeEmailInput): Promise<ComposeEmailResult>;
  routeAssistantIntent(input: AssistantIntentInput): Promise<AssistantIntent>;
}

// ---------------------------------------------------------------------------
// Agentic tool-calling layer (OpenAI-compatible function calling).
// These types are the wire format used with OpenRouter's /chat/completions
// `tools` API. The tool schemas (see agent-tools.ts) are the single source of
// truth for what the model can do.
// ---------------------------------------------------------------------------

export type AgentToolCall = {
  id: string;
  name: string;
  /** Raw JSON string of arguments emitted by the model. */
  arguments: string;
};

export type AgentMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: Array<{
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }>;
    }
  | { role: "tool"; tool_call_id: string; name: string; content: string };

export type AgentToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type AgentCompletion = {
  content: string | null;
  toolCalls: AgentToolCall[];
};

export type RunAgentChatInput = {
  messages: AgentMessage[];
  tools: AgentToolDefinition[];
};

/**
 * Providers that support structured tool calling for the assistant agent loop.
 * Not every AIProvider implements this (e.g. mock), so it is a separate
 * capability interface resolved via getToolCallingProvider().
 */
export interface ToolCallingProvider {
  runAgentChat(input: RunAgentChatInput): Promise<AgentCompletion>;
}
