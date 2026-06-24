import { getAssistantModelName, getToolCallingProvider } from "@/lib/ai/provider";
import type { AgentMessage } from "@/lib/ai/types";
import {
  AGENT_TOOLS,
  getAgentToolDefinitions,
  type AgentCard,
  type AgentSearchResult,
  type AgentToolContext
} from "@/lib/assistant/agent-tools";
import {
  getAssistantInboxContext,
  getEmailContextById,
  getSelectedEmailContext
} from "@/lib/assistant/tools";
import { getAssistantTimezone } from "@/lib/assistant/search-tools";

const MAX_STEPS = 6;

export type AgentSessionContext = {
  selectedEmailId?: string | null;
  lastReferencedEmailId?: string | null;
  lastSearchResults?: Array<{
    emailMessageId: string;
    sender?: string;
    subject?: string;
  }>;
};

export type AgentHistoryTurn = { role: "user" | "assistant"; content: string };

export type AgentRunInput = {
  message: string;
  selectedEmailId?: string | null;
  session?: AgentSessionContext | null;
  /** Prior chat turns (oldest first), excluding the current message. */
  history?: AgentHistoryTurn[] | null;
};

export type AgentRunResult = {
  message: string;
  cards: AgentCard[];
  searchResults: AgentSearchResult[];
  usedTools: string[];
};

function buildSystemPrompt(): string {
  const timezone = getAssistantTimezone();
  const now = new Date();
  const today = now.toLocaleDateString("en-CA", { timeZone: timezone });
  const weekday = now.toLocaleDateString("en-US", { timeZone: timezone, weekday: "long" });

  return [
    "You are ExecShield, an autonomous executive inbox assistant for a busy CEO.",
    `Today is ${weekday}, ${today} (timezone ${timezone}). Use this for any relative date reasoning such as today, tomorrow, or this week.`,
    "",
    "Your job is to understand the user's request and ACT on it using the available tools. Prefer taking action over asking questions, unless a required detail is genuinely missing or ambiguous.",
    "",
    "Tools:",
    "- search_emails / list_emails: find emails in the synced inbox.",
    "- get_email: read the full details of one email, including the real recipient address, before drafting a reply.",
    "- categorize_email: relabel an email.",
    "- draft_email: prepare an email draft for the user to review. This NEVER sends; the user reviews an editable card and clicks Send.",
    "",
    "Rules:",
    "- Any action that SENDS an email or CHANGES a calendar MUST go through: prepare a draft/proposal, the user reviews a confirmation card, then the user executes it. You only PREPARE. You never send or commit changes yourself.",
    "- To reply to or delegate an email, FIRST get_email or search_emails to obtain the real recipient address and context, THEN call draft_email with a complete body that you write.",
    "- Never invent email addresses, names, dates, or times. If the recipient is unknown and cannot be found, ask the user for it.",
    "- If the target email is ambiguous or several match, ask one short clarifying question instead of guessing.",
    "- For short follow-ups like 'reply to it', 'summarize it', or 'confirm it', use the selected or last-referenced email provided in the context.",
    "- When you finish, reply with a short, plain-language confirmation of what you did or prepared. Be concise and executive. Do not use markdown or code fences."
  ].join("\n");
}

async function buildContextMessage(input: AgentRunInput): Promise<string> {
  const selectedId = input.selectedEmailId ?? input.session?.selectedEmailId ?? null;
  const [selected, lastReferenced, inbox] = await Promise.all([
    getSelectedEmailContext(selectedId),
    getEmailContextById(input.session?.lastReferencedEmailId ?? null),
    getAssistantInboxContext(selectedId)
  ]);

  const context = {
    selectedEmail: selected
      ? {
          emailMessageId: selected.id,
          sender: selected.sender,
          senderEmail: selected.senderEmail,
          subject: selected.subject,
          summary: selected.summary,
          label: selected.label
        }
      : null,
    lastReferencedEmail: lastReferenced
      ? {
          emailMessageId: lastReferenced.id,
          sender: lastReferenced.sender,
          senderEmail: lastReferenced.senderEmail,
          subject: lastReferenced.subject
        }
      : null,
    recentSearchResults: input.session?.lastSearchResults?.slice(0, 5) ?? [],
    recentInbox: inbox.latestEmails.slice(0, 6)
  };

  return [
    "Current context (use only this; do not invent beyond it):",
    JSON.stringify(context, null, 2)
  ].join("\n");
}

/**
 * Runs the agentic tool-calling loop: the model selects tools, the backend
 * executes them, results are fed back, and the loop repeats until the model
 * produces a final answer or proposes confirmation cards.
 */
export async function runAssistantAgent(input: AgentRunInput): Promise<AgentRunResult> {
  const provider = getToolCallingProvider();
  const tools = getAgentToolDefinitions();
  const toolCtx: AgentToolContext = {
    selectedEmailId: input.selectedEmailId ?? input.session?.selectedEmailId ?? null
  };

  console.info("[assistant-agent] model:", getAssistantModelName());

  // Keep the last few turns so short follow-ups ("yes", "do the second one",
  // "reply to it") are understood from real conversation context — not keywords.
  const history = (input.history ?? [])
    .filter((turn) => turn.content?.trim())
    .slice(-10)
    .map((turn): AgentMessage => ({ role: turn.role, content: turn.content }));

  const messages: AgentMessage[] = [
    { role: "system", content: buildSystemPrompt() },
    { role: "user", content: await buildContextMessage(input) },
    ...history,
    { role: "user", content: input.message }
  ];

  const cards: AgentCard[] = [];
  const searchResults: AgentSearchResult[] = [];
  const usedTools: string[] = [];
  let finalMessage = "";

  for (let step = 0; step < MAX_STEPS; step += 1) {
    const completion = await provider.runAgentChat({ messages, tools });

    if (completion.toolCalls.length === 0) {
      finalMessage = completion.content?.trim() || "";
      break;
    }

    // Echo the assistant's tool-call message back into the transcript.
    messages.push({
      role: "assistant",
      content: completion.content,
      tool_calls: completion.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments }
      }))
    });

    for (const call of completion.toolCalls) {
      usedTools.push(call.name);
      const tool = AGENT_TOOLS[call.name];
      if (!tool) {
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          name: call.name,
          content: JSON.stringify({ error: `Unknown tool: ${call.name}` })
        });
        continue;
      }

      try {
        const result = await tool.handler(call.arguments, toolCtx);
        if (result.card) cards.push(result.card);
        if (result.searchResults?.length) searchResults.push(...result.searchResults);
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          name: call.name,
          content: JSON.stringify(result.modelResult)
        });
      } catch (error) {
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          name: call.name,
          content: JSON.stringify({
            error: error instanceof Error ? error.message : "Tool execution failed."
          })
        });
      }
    }
  }

  if (!finalMessage) {
    finalMessage = cards.length
      ? "I prepared the action below for your review."
      : "I worked on that but could not produce a final answer. Try rephrasing the request.";
  }

  return { message: finalMessage, cards, searchResults, usedTools };
}
