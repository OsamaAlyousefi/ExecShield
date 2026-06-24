"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type Triage = {
  id: string;
  priority: number;
  bucket: "decide_now" | "delegate" | "fyi" | "can_wait" | string;
  primaryLabel: string | null;
  secondaryLabels: string[];
  summary: string;
  action: string;
  delegateTo: string | null;
  priorityReason: string;
  riskLevel: "low" | "medium" | "high" | string;
  riskReason: string;
  riskSignals: string[];
  tasks: string[];
  followUp: {
    needed: boolean;
    suggestedDateText: string | null;
    reason: string | null;
  };
  status: string;
  errorMessage: string | null;
};

type ReplyDraft = {
  id: string;
  label: string;
  body: string;
  selected: boolean;
  gmailDraftId: string | null;
  status: string;
};

type Message = {
  id: string;
  gmailMessageId: string;
  senderName: string | null;
  senderEmail: string | null;
  subject: string | null;
  snippet: string | null;
  bodyText: string | null;
  receivedAt: string;
  isUnread: boolean;
  hasAttachments: boolean;
  links: string[];
  triage: Triage | null;
  state: { status: string; delegatedTo: string | null } | null;
  replyDrafts: ReplyDraft[];
};

type SetupStatus = {
  missingGoogle: string[];
  missingGemini: string[];
  missingOpenRouter: string[];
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
  ai: {
    provider: string;
    configured: boolean;
    model: string;
    lastError: string | null;
  };
};

type DashboardPayload = {
  connected: boolean;
  setup: SetupStatus | null;
  messages: Message[];
};

type Toast = { type: "success" | "error" | "info"; text: string } | null;
type SyncMode = "inbox_recent" | "unread" | "recent30" | "recent90" | "all_recent" | "refresh_latest";
type AssistantActionPreview = {
  type: "action_preview";
  action: "send_email" | "create_gmail_draft";
  title: string;
  summary: string;
  data: {
    to: string;
    subject: string;
    body: string;
    threadId?: string | null;
    emailMessageId?: string | null;
  };
  requiresConfirmation: boolean;
};
type AssistantSearchResult = {
  emailMessageId: string;
  sender: string;
  senderEmail?: string | null;
  subject: string;
  summary: string;
  receivedAt: string | null;
  label: string | null;
  reason?: string;
  score?: number;
};
type UiEmailDraftCard = {
  type: "email_draft";
  title: string;
  summary: string;
  data: {
    to: string;
    subject: string;
    body: string;
    threadId?: string | null;
    emailMessageId?: string | null;
  };
};
type UiCalendarEventCard = {
  type: "calendar_event";
  mode: "create" | "reschedule" | "delete";
  title: string;
  summary: string;
  data: {
    summary: string;
    startDateTime: string;
    endDateTime: string | null;
    attendees: string[];
    timezone: string;
    description: string | null;
    eventId: string | null;
    relatedEmailMessageId: string | null;
  };
};
type UiCard = UiEmailDraftCard | UiCalendarEventCard;
type AssistantChatResponse =
  | { type: "answer"; message: string; clearPendingAction?: boolean }
  | { type: "calendar_not_available"; message: string }
  | AssistantActionPreview
  | { type: "search_results"; message: string; results: AssistantSearchResult[] }
  | { type: "cards"; message: string; cards: UiCard[] }
  | {
      type: "clarification";
      message: string;
      options?: Array<{ label: string; emailMessageId: string }>;
    };
type AssistantChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  preview?: AssistantActionPreview;
  results?: AssistantSearchResult[];
  cards?: UiCard[];
};
type AssistantSessionState = {
  selectedEmailId?: string | null;
  lastReferencedEmailId?: string | null;
  lastIntent?: string | null;
  pendingAction?: AssistantActionPreview | null;
  lastSearchResults?: Array<{
    emailMessageId: string;
    sender?: string;
    senderEmail?: string | null;
    subject?: string;
    snippet?: string | null;
    receivedAt?: string | null;
    reason?: string;
  }>;
};
type FilterKey =
  | "inbox"
  | "drafts"
  | "sent"
  | "done"
  | "to_respond"
  | "decision_needed"
  | "delegate"
  | "fyi"
  | "meeting_update"
  | "follow_up"
  | "risk_flagged"
  | "task";

const LABEL_BY_FILTER: Partial<Record<FilterKey, string>> = {
  to_respond: "To respond",
  decision_needed: "Decision needed",
  delegate: "Delegate",
  fyi: "FYI",
  meeting_update: "Meeting update",
  follow_up: "Follow up",
  risk_flagged: "Risk flagged",
  task: "Task"
};

function cx(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

function formatTime(value: string) {
  const date = new Date(value);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(undefined, {
    month: sameDay ? undefined : "short",
    day: sameDay ? undefined : "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function relativeTime(value: string | null | undefined) {
  if (!value) return "Never synced";
  const diff = Date.now() - new Date(value).getTime();
  const minutes = Math.max(0, Math.round(diff / 60000));
  if (minutes < 1) return "Synced just now";
  if (minutes < 60) return `Synced ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Synced ${hours} hr ago`;
  return `Synced ${formatTime(value)}`;
}

function statusOf(message: Message) {
  return message.state?.status ?? "open";
}

function isRisky(message: Message) {
  return ["medium", "high"].includes(message.triage?.riskLevel ?? "");
}

function fallbackPrimaryLabel(message: Message) {
  if (message.triage?.status === "failed") return "AI failed";
  if (!message.triage) return "Not triaged";
  if (message.triage.bucket === "decide_now") return "Decision needed";
  if (message.triage.bucket === "delegate") return "Delegate";
  if (message.triage.bucket === "fyi") return "FYI";
  return "FYI";
}

function labelTone(label: string) {
  if (label === "AI failed") return "danger" as const;
  if (label === "Risk flagged") return "danger" as const;
  if (label === "To respond") return "red" as const;
  if (label === "Decision needed") return "blue" as const;
  if (label === "Delegate") return "purple" as const;
  if (label === "Meeting update") return "indigo" as const;
  if (label === "FYI") return "slate" as const;
  return "muted" as const;
}

// "FYI" now absorbs the former "Notification" and "Low priority" buckets, so old
// triage output collapses into the merged label without needing a re-triage.
function normalizeLabel(label: string) {
  return label === "Notification" || label === "Low priority" ? "FYI" : label;
}

function messageLabels(message: Message) {
  if (!message.triage) return { primary: "Not triaged", secondary: [] as string[], all: [] as string[] };
  if (message.triage.status === "failed") {
    return { primary: "AI failed", secondary: [] as string[], all: [] as string[] };
  }
  const primary = normalizeLabel(message.triage.primaryLabel || fallbackPrimaryLabel(message));
  const secondary = [...new Set((message.triage.secondaryLabels ?? []).map(normalizeLabel))].filter(
    (value) => value !== primary
  );
  if (isRisky(message) && primary !== "Risk flagged" && !secondary.includes("Risk flagged")) {
    secondary.push("Risk flagged");
  }
  if ((message.triage.tasks ?? []).length > 0 && primary !== "Task" && !secondary.includes("Task")) {
    secondary.push("Task");
  }
  if (message.triage.followUp?.needed && primary !== "Follow up" && !secondary.includes("Follow up")) {
    secondary.push("Follow up");
  }
  return { primary, secondary, all: [primary, ...secondary] };
}

// A primary-category folder shows an email only when it is that email's PRIMARY
// label, so each email lands in exactly one category (matching its row pill).
// Risk flagged / Task / Follow up are cross-cutting tags layered on any primary.
function matchesLabel(message: Message, label: string) {
  if (label === "Risk flagged") return isRisky(message);
  if (label === "Task") return (message.triage?.tasks ?? []).length > 0;
  if (label === "Follow up") return messageLabels(message).all.includes("Follow up");
  return messageLabels(message).primary === label;
}

function isAutomatedSender(message: Message) {
  const sender = `${message.senderName ?? ""} ${message.senderEmail ?? ""}`.toLowerCase();
  return /(no-?reply|notification|alert|security|google|linkedin|indeed|bank)/i.test(sender);
}

function shortSnippet(message: Message) {
  if (isAutomatedSender(message)) return "";
  const cleaned = (message.snippet ?? "")
    .replace(/\s+/g, " ")
    .replace(/your verification code.*$/i, "")
    .replace(/your google account.*$/i, "")
    .trim();
  if (!cleaned) return "";
  return cleaned.length > 70 ? `${cleaned.slice(0, 67)}...` : cleaned;
}

function truncateText(value: string, maxLength: number) {
  return value.length > maxLength ? `${value.slice(0, maxLength - 3)}...` : value;
}

function listSummary(message: Message) {
  if (message.triage?.status === "failed") return "AI summary unavailable. Re-analyze.";
  if (message.triage?.summary) return truncateText(message.triage.summary.replace(/\s+/g, " ").trim(), 80);
  return shortSnippet(message);
}

function senderDisplay(message: Message) {
  const name = message.senderName?.trim();
  const email = message.senderEmail?.trim();
  return name || email || "Unknown sender";
}

function assistantSuggestions(message: Message | null) {
  if (!message) {
    return [
      "What needs my attention today?",
      "Do I have any meetings today?",
      "Find possible interview emails",
      "Show emails I need to reply to"
    ];
  }

  return ["Summarize this email", "Draft a reply", "Can I ignore this?", "Is this urgent?"];
}

function bucketLabel(bucket?: string) {
  return (
    {
      decide_now: "Decision needed",
      delegate: "Delegate",
      fyi: "FYI",
      can_wait: "Low priority"
    }[bucket ?? ""] ?? "Not triaged"
  );
}

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error ?? "Request failed.");
  }
  return data as T;
}

export function Dashboard() {
  const [data, setData] = useState<DashboardPayload>({
    connected: false,
    setup: null,
    messages: []
  });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterKey>("inbox");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [syncMode, setSyncMode] = useState<SyncMode>("inbox_recent");
  const [draftBodies, setDraftBodies] = useState<Record<string, string>>({});
  const [selectedDrafts, setSelectedDrafts] = useState<Record<string, string | null>>({});
  const [composeOpen, setComposeOpen] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const response = await fetch("/api/dashboard", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok || payload.ok === false) {
        throw new Error(payload.error ?? "Dashboard load failed.");
      }
      setData({
        connected: payload.connected,
        setup: payload.setup,
        messages: payload.messages
      });
      setDraftBodies((current) => {
        const next = { ...current };
        for (const message of payload.messages as Message[]) {
          const draft = message.replyDrafts[0];
          if (draft && !next[message.id]) next[message.id] = draft.body;
        }
        return next;
      });
    } catch (error) {
      setToast({
        type: "error",
        text: error instanceof Error ? error.message : "Dashboard load failed."
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    const params = new URLSearchParams(window.location.search);
    const error = params.get("error");
    const connected = params.get("connected");
    if (error) setToast({ type: "error", text: error });
    if (connected) setToast(null);
  }, []);

  const setup = data.setup;
  const setupMissing = Boolean(
    (setup?.missingGoogle.length ?? 0) > 0 ||
      (setup?.missingGemini.length ?? 0) > 0 ||
      (setup?.missingOpenRouter.length ?? 0) > 0
  );
  const aiReady = setup?.ai.configured ?? false;
  const hasMessages = data.messages.length > 0;
  const syncRan = Boolean(setup?.sync.createdAt);

  const counts = useMemo(() => {
    return {
      inbox: data.messages.filter((message) => !["done", "sent"].includes(statusOf(message))).length,
      drafts: data.messages.filter(
        (message) =>
          statusOf(message) === "draft_created" ||
          message.replyDrafts.some((draft) => draft.status === "gmail_draft_created")
      ).length,
      sent: data.messages.filter((message) => statusOf(message) === "sent").length,
      done: data.messages.filter((message) => statusOf(message) === "done").length,
      to_respond: data.messages.filter((message) => matchesLabel(message, "To respond")).length,
      decision_needed: data.messages.filter((message) => matchesLabel(message, "Decision needed")).length,
      delegate: data.messages.filter((message) => matchesLabel(message, "Delegate")).length,
      fyi: data.messages.filter((message) => matchesLabel(message, "FYI")).length,
      meeting_update: data.messages.filter((message) => matchesLabel(message, "Meeting update")).length,
      follow_up: data.messages.filter((message) => matchesLabel(message, "Follow up")).length,
      risk_flagged: data.messages.filter(isRisky).length,
      task: data.messages.filter((message) => matchesLabel(message, "Task")).length
    } satisfies Record<FilterKey, number>;
  }, [data.messages]);

  const filteredMessages = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matches = data.messages.filter((message) => {
      const state = statusOf(message);
      const text = [
        message.senderName,
        message.senderEmail,
        message.subject,
        message.snippet,
        message.triage?.summary
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      if (query && !text.includes(query)) return false;
      if (filter === "inbox") return !["done", "sent"].includes(state);
      if (filter === "drafts") {
        return (
          state === "draft_created" ||
          message.replyDrafts.some((draft) => draft.status === "gmail_draft_created")
        );
      }
      if (filter === "sent") return state === "sent";
      if (filter === "done") return state === "done";
      const label = LABEL_BY_FILTER[filter];
      if (label) return matchesLabel(message, label);
      return false;
    });
    return matches.sort((a, b) => {
      const receivedDiff = new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime();
      if (["inbox", "drafts", "sent", "done"].includes(filter)) return receivedDiff;
      const priorityDiff = (b.triage?.priority ?? 0) - (a.triage?.priority ?? 0);
      return priorityDiff || receivedDiff;
    });
  }, [data.messages, filter, search]);

  const selectedMessage = data.messages.find((message) => message.id === selectedId) ?? null;

  const summary = useMemo(() => {
    return {
      toRespond: counts.to_respond,
      decision: counts.decision_needed,
      delegate: counts.delegate,
      untriaged: data.messages.filter((message) => !message.triage).length
    };
  }, [counts, data.messages]);

  async function runAction(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setToast({ type: "info", text: `${label}...` });
    try {
      await fn();
    } catch (error) {
      setToast({
        type: "error",
        text: error instanceof Error ? error.message : "Action failed."
      });
    } finally {
      setBusy(null);
    }
  }

  async function refreshWithToast(text: string) {
    await load();
    setToast({ type: "success", text });
  }

  function currentDraft(message: Message) {
    const selectedDraft = selectedDrafts[message.id];
    const draft = message.replyDrafts.find((reply) => reply.id === selectedDraft) ?? message.replyDrafts[0];
    return {
      id: draft?.id ?? null,
      body: draftBodies[message.id] ?? draft?.body ?? ""
    };
  }

  return (
    <main className="min-h-screen bg-[#f6f3ee] text-slate-950">
      <TopBar
        connected={data.connected}
        lastSync={setup?.sync.createdAt ?? setup?.gmail.lastSyncAt ?? null}
        search={search}
        setSearch={setSearch}
        syncMode={syncMode}
        setSyncMode={setSyncMode}
        canSync={data.connected && busy === null}
        busy={busy}
        onSync={() =>
          runAction("Syncing inbox", async () => {
            const result = await postJson<{ message: string }>("/api/sync/gmail", {
              mode: syncMode
            });
            await refreshWithToast(result.message);
          })
        }
        onDisconnect={() => setDisconnectOpen(true)}
      />

      <div className="mx-auto flex min-h-[calc(100vh-73px)] max-w-[1500px] flex-col gap-3 px-3 py-3 lg:grid lg:grid-cols-[240px_minmax(0,1fr)_380px]">
        <section className="order-1 min-h-[520px] rounded-xl border border-slate-200 bg-white shadow-sm lg:order-2">
          {setupMissing && (
            <div className="m-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <span className="font-semibold">Setup required</span>
              <span className="mx-2">-</span>
              <Link className="font-semibold underline" href="/setup">
                open setup
              </Link>
            </div>
          )}
          {toast && <ToastCard toast={toast} />}

          <EmailListHeader
            count={filteredMessages.length}
            title={labelForFilter(filter)}
            hasMessages={hasMessages}
            untriaged={summary.untriaged}
            canTriage={hasMessages && aiReady && busy === null}
            onTriage={() =>
              runAction("Running AI triage", async () => {
                const result = await postJson<{
                  completed: number;
                  failed: number;
                  errorMessage: string | null;
                }>("/api/triage", {});
                await load();
                setToast({
                  type: result.failed > 0 ? "error" : "success",
                  text:
                    result.failed > 0 && result.errorMessage
                      ? result.errorMessage
                      : `Triage complete. ${result.completed} messages updated, ${result.failed} failed.`
                });
              })
            }
          />

          <div className="divide-y divide-slate-100">
            {loading ? (
              <CenterEmpty title="Loading inbox" body="Checking Gmail connection and local email records." />
            ) : !data.connected ? (
              <ConnectEmpty />
            ) : !hasMessages && !syncRan ? (
              <CenterEmpty
                title="Gmail connected. Sync your inbox to load recent emails."
                body="Inbox recent is selected by default so the newest inbox emails appear after sync."
              />
            ) : !hasMessages && syncRan ? (
              <CenterEmpty
                title="No emails found for the last sync."
                body="Try Recent 90 days from the sync dropdown."
              />
            ) : filteredMessages.length === 0 ? (
              <CenterEmpty title="No emails match this view." body="Try another folder, AI label, or search term." />
            ) : (
              filteredMessages.map((message) => (
                <EmailRow
                  key={message.id}
                  message={message}
                  selected={selectedMessage?.id === message.id}
                  onSelect={() => setSelectedId(message.id)}
                />
              ))
            )}
          </div>
        </section>

        <aside className="order-2 lg:order-1">
          <Sidebar
            filter={filter}
            setFilter={setFilter}
            counts={counts}
            onCompose={() => setComposeOpen(true)}
          />
        </aside>

        <aside className="order-3 rounded-xl border border-slate-200 bg-white shadow-sm">
          <AssistantPanel
            message={selectedMessage}
            draft={selectedMessage ? currentDraft(selectedMessage) : { id: null, body: "" }}
            selectedDraftId={selectedMessage ? selectedDrafts[selectedMessage.id] ?? null : null}
            busy={busy}
            setDraftBodies={setDraftBodies}
            setSelectedDrafts={setSelectedDrafts}
            onSelectEmail={setSelectedId}
            runAction={runAction}
            refreshWithToast={refreshWithToast}
            setToast={setToast}
          />
        </aside>
      </div>
      {composeOpen && (
        <ComposeModal
          connected={data.connected}
          busy={busy}
          runAction={runAction}
          refreshWithToast={refreshWithToast}
          setToast={setToast}
          onClose={() => setComposeOpen(false)}
        />
      )}
      {disconnectOpen && (
        <DisconnectGmailModal
          busy={busy}
          onCancel={() => setDisconnectOpen(false)}
          onDisconnect={() =>
            runAction("Disconnecting Gmail", async () => {
              const result = await postJson<{ message: string }>("/api/auth/google/disconnect");
              setDisconnectOpen(false);
              setSelectedId(null);
              await refreshWithToast(result.message);
            })
          }
        />
      )}
    </main>
  );
}

function TopBar(props: {
  connected: boolean;
  lastSync: string | null;
  search: string;
  setSearch: (value: string) => void;
  syncMode: SyncMode;
  setSyncMode: (value: SyncMode) => void;
  canSync: boolean;
  busy: string | null;
  onSync: () => void;
  onDisconnect: () => void;
}) {
  return (
    <header className="sticky top-0 z-20 border-b border-slate-200 bg-[#fbfaf7]/95 backdrop-blur">
      <div className="mx-auto flex max-w-[1500px] flex-col gap-3 px-3 py-3 lg:flex-row lg:items-center">
        <div className="flex min-w-[240px] items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-950 text-sm font-bold text-white">
            ES
          </div>
          <div>
            <p className="text-sm font-semibold">ExecShield</p>
            <p className="text-xs text-slate-500">Gmail inbox assistant</p>
          </div>
        </div>

        <label className="relative flex flex-1 items-center">
          <input
            className="focus-ring h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 shadow-sm"
            placeholder="Search emails"
            value={props.search}
            onChange={(event) => props.setSearch(event.target.value)}
          />
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex h-10 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
            <select
              className="h-full bg-white px-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              value={props.syncMode}
              onChange={(event) => props.setSyncMode(event.target.value as SyncMode)}
              disabled={props.busy !== null}
              aria-label="Sync scope"
            >
              <option value="refresh_latest">Latest only</option>
              <option value="inbox_recent">Inbox recent</option>
              <option value="all_recent">All recent</option>
              <option value="unread">Unread only</option>
              <option value="recent30">Recent 30 days</option>
              <option value="recent90">Recent 90 days</option>
            </select>
            <button
              className="focus-ring inline-flex h-full items-center border-l border-slate-200 px-4 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-50 active:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={!props.canSync}
              title={!props.connected ? "Gmail must be connected before syncing." : "Sync your inbox"}
              onClick={props.onSync}
            >
              {props.busy === "Syncing inbox" ? "Syncing…" : "Sync"}
            </button>
          </div>
          <GmailBadge connected={props.connected} busy={props.busy} onDisconnect={props.onDisconnect} />
          <div className="hidden text-xs text-slate-500 xl:block">{relativeTime(props.lastSync)}</div>
        </div>
      </div>
    </header>
  );
}

function Sidebar(props: {
  filter: FilterKey;
  setFilter: (filter: FilterKey) => void;
  counts: Record<FilterKey, number>;
  onCompose: () => void;
}) {
  const folders: Array<[FilterKey, string]> = [
    ["inbox", "Inbox"],
    ["drafts", "Drafts"],
    ["sent", "Sent"],
    ["done", "Done"]
  ];
  const labels: Array<[FilterKey, string, string]> = [
    ["to_respond", "To respond", "bg-red-500"],
    ["decision_needed", "Decision needed", "bg-blue-500"],
    ["delegate", "Delegate", "bg-violet-500"],
    ["fyi", "FYI", "bg-slate-400"],
    ["meeting_update", "Meeting update", "bg-indigo-500"]
  ];

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm lg:sticky lg:top-[86px]">
      <div className="mb-3 flex items-center justify-between lg:hidden">
        <p className="text-sm font-semibold">Mailbox</p>
        <Link className="text-xs font-semibold text-slate-500" href="/setup">
          Setup
        </Link>
      </div>
      <button
        className="focus-ring mb-3 w-full rounded-lg border border-slate-200 bg-[#fbfaf7] px-3 py-2 text-left text-sm font-semibold text-slate-700"
        onClick={props.onCompose}
      >
        Compose / New email
      </button>
      <nav className="space-y-1">
        {folders.map(([key, label]) => (
          <SidebarItem
            key={key}
            active={props.filter === key}
            label={label}
            count={props.counts[key]}
            onClick={() => props.setFilter(key)}
          />
        ))}
      </nav>
      <div className="my-4 border-t border-slate-200" />
      <div className="flex items-center justify-between px-2">
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">Labels</p>
        <Link className="hidden text-xs font-semibold text-slate-500 lg:block" href="/setup">
          Setup
        </Link>
      </div>
      <nav className="mt-2 space-y-1">
        {labels.map(([key, label, color]) => (
          <SidebarItem
            key={key}
            active={props.filter === key}
            label={label}
            count={props.counts[key]}
            color={color}
            onClick={() => props.setFilter(key)}
          />
        ))}
      </nav>
    </div>
  );
}

function SidebarItem(props: {
  active: boolean;
  label: string;
  count: number;
  color?: string;
  onClick: () => void;
}) {
  return (
    <button
      className={cx(
        "focus-ring flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-sm",
        props.active ? "bg-slate-950 font-semibold text-white" : "text-slate-700 hover:bg-slate-50"
      )}
      onClick={props.onClick}
    >
      <span className="flex min-w-0 items-center gap-2">
        {props.color && <span className={cx("h-2.5 w-2.5 rounded-full", props.color)} />}
        <span className="truncate">{props.label}</span>
      </span>
      <span
        className={cx(
          "ml-2 rounded-full px-2 py-0.5 text-xs",
          props.active ? "bg-white/15 text-white" : "bg-slate-100 text-slate-500"
        )}
      >
        {props.count}
      </span>
    </button>
  );
}

function EmailListHeader(props: {
  count: number;
  title: string;
  hasMessages: boolean;
  untriaged: number;
  canTriage: boolean;
  onTriage: () => void;
}) {
  return (
    <div className="border-b border-slate-200 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">{props.title}</h1>
          <p className="text-xs text-slate-500">{props.count} emails in this view</p>
        </div>
        {props.hasMessages && props.untriaged > 0 && (
          <div className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-sm text-teal-900">
            <span>{props.untriaged} not triaged yet</span>
            <button
              className="font-semibold underline disabled:opacity-50"
              disabled={!props.canTriage}
              onClick={props.onTriage}
            >
              Run AI Triage
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function EmailRow({ message, selected, onSelect }: { message: Message; selected: boolean; onSelect: () => void }) {
  const labels = messageLabels(message);
  const preview = listSummary(message);
  return (
    <button
      className={cx(
        "focus-ring block w-full px-4 py-3 text-left transition hover:bg-slate-50",
        selected && "bg-teal-50/70"
      )}
      onClick={onSelect}
    >
      <span className="min-w-0 space-y-1">
        <span className="flex min-w-0 items-baseline justify-between gap-3">
          <span className="truncate text-sm font-semibold text-slate-900">
            {senderDisplay(message)}
          </span>
          <span className="shrink-0 whitespace-nowrap text-xs font-medium text-slate-500">
            {formatTime(message.receivedAt)}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <LabelPill tone={labelTone(labels.primary)}>{labels.primary}</LabelPill>
          <span className="truncate text-sm font-medium text-slate-900">
            {message.subject || "(No subject)"}
          </span>
        </span>
        <span className="block truncate text-sm text-slate-500">
          {preview || "No preview available."}
        </span>
      </span>
    </button>
  );
}

function AssistantPanel(props: {
  message: Message | null;
  draft: { id: string | null; body: string };
  selectedDraftId: string | null;
  busy: string | null;
  setDraftBodies: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  setSelectedDrafts: React.Dispatch<React.SetStateAction<Record<string, string | null>>>;
  onSelectEmail: (id: string) => void;
  runAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  refreshWithToast: (text: string) => Promise<void>;
  setToast: React.Dispatch<React.SetStateAction<Toast>>;
}) {
  const [tab, setTab] = useState<"assistant" | "email">("assistant");

  return (
    <div className="flex max-h-[calc(100vh-96px)] min-h-[620px] flex-col overflow-hidden">
      <div className="border-b border-slate-200 p-3">
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
          <button
            className={cx(
              "focus-ring rounded-md px-3 py-2 text-sm font-semibold",
              tab === "assistant" ? "bg-white text-slate-950 shadow-sm" : "text-slate-600"
            )}
            onClick={() => setTab("assistant")}
          >
            Assistant
          </button>
          <button
            className={cx(
              "focus-ring rounded-md px-3 py-2 text-sm font-semibold",
              tab === "email" ? "bg-white text-slate-950 shadow-sm" : "text-slate-600"
            )}
            onClick={() => setTab("email")}
          >
            Email
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {tab === "assistant" ? (
          <div className="space-y-3">
            {props.message && (
              <div className="rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm text-teal-950">
                <p className="font-semibold">Selected: {props.message.subject || "(No subject)"}</p>
                <button
                  className="mt-1 text-xs font-semibold underline"
                  onClick={() => setTab("email")}
                >
                  View email
                </button>
              </div>
            )}
            <ExecShieldAssistant {...props} message={props.message} />
          </div>
        ) : (
          <EmailDetailTab {...props} />
        )}
      </div>
    </div>
  );
}

function EmailDetailTab(props: {
  message: Message | null;
  busy: string | null;
  runAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  refreshWithToast: (text: string) => Promise<void>;
}) {
  if (!props.message) {
    return (
      <div>
        <h2 className="text-lg font-semibold">Select an email</h2>
        <p className="mt-1 text-sm text-slate-500">Email details, AI summary, and original body will appear here.</p>
      </div>
    );
  }

  const message = props.message;

  return (
    <div className="space-y-4">
      <section className="border-b border-slate-200 pb-4">
        <p className="break-words text-base font-semibold">{senderDisplay(message)}</p>
        {message.senderName && message.senderEmail && (
          <p className="mt-1 break-words text-sm text-slate-500">{message.senderEmail}</p>
        )}
        <p className="mt-1 text-xs font-medium text-slate-400">{formatTime(message.receivedAt)}</p>
        <h2 className="mt-3 break-words text-lg font-semibold">{message.subject || "(No subject)"}</h2>
      </section>
      <section>
        <p className="text-xs font-semibold uppercase text-slate-500">AI summary</p>
        <p className="mt-2 text-sm leading-6 text-slate-800">
          {message.triage?.status === "failed"
            ? "AI analysis failed."
            : message.triage?.summary ?? "Not analyzed yet."}
        </p>
        {message.triage?.status === "failed" && message.triage.errorMessage && (
          <details className="mt-3 rounded-md bg-slate-50 p-3 text-xs text-slate-600">
            <summary className="cursor-pointer font-semibold">Developer details</summary>
            <p className="mt-2 break-words">{message.triage.errorMessage}</p>
          </details>
        )}
        {(!message.triage || message.triage.status === "failed") && (
          <button
            className="focus-ring mt-3 rounded-lg bg-slate-950 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
            disabled={props.busy !== null}
            title="Run AI analysis again for this email."
            onClick={() =>
              props.runAction("Running AI analysis", async () => {
                const result = await postJson<{
                  completed: number;
                  failed: number;
                  errorMessage: string | null;
                }>(`/api/messages/${message.id}/retriage`);
                if (result.failed > 0 && result.errorMessage) {
                  await props.refreshWithToast(result.errorMessage);
                } else {
                  await props.refreshWithToast(
                    `Analysis complete. ${result.completed} updated, ${result.failed} failed.`
                  );
                }
              })
            }
          >
            {message.triage?.status === "failed" ? "Re-analyze" : "Run AI analysis"}
          </button>
        )}
      </section>
      <section>
        <p className="text-xs font-semibold uppercase text-slate-500">Original email</p>
        <div className="mt-2 h-72 max-h-[36rem] min-h-44 resize-y overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">
          {message.bodyText || message.snippet || "No body text available."}
        </div>
      </section>
    </div>
  );
}

function AssistantMarkdown({ text }: { text: string }) {
  return (
    <div className="space-y-2 break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p className="whitespace-pre-wrap">{children}</p>,
          ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5">{children}</ol>,
          li: ({ children }) => <li>{children}</li>,
          strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
          em: ({ children }) => <em className="italic">{children}</em>,
          h1: ({ children }) => <p className="font-semibold">{children}</p>,
          h2: ({ children }) => <p className="font-semibold">{children}</p>,
          h3: ({ children }) => <p className="font-semibold">{children}</p>,
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer" className="font-medium underline">
              {children}
            </a>
          ),
          code: ({ children }) => (
            <code className="rounded bg-slate-200 px-1 py-0.5 text-xs">{children}</code>
          )
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

function formatCardDateTime(value: string) {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}):(\d{2})/.exec(value.trim());
  if (!match) return value;
  const [, y, mo, d, hh, mm] = match;
  const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm));
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(date);
}

function EmailDraftCardView(props: {
  card: UiEmailDraftCard;
  busy: string | null;
  runAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  refreshWithToast: (text: string) => Promise<void>;
}) {
  const [body, setBody] = useState(props.card.data.body);
  const [status, setStatus] = useState<"open" | "sent" | "cancelled">("open");

  if (status === "cancelled") return null;
  if (status === "sent") {
    return (
      <div className="rounded-lg border border-teal-200 bg-teal-50 p-3 text-xs text-teal-900">
        Email sent to {props.card.data.to}.
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 text-slate-800">
      <p className="text-sm font-semibold">{props.card.title}</p>
      <p className="mt-1 text-xs text-slate-500">{props.card.summary}</p>
      <div className="mt-3 space-y-2 text-xs">
        <p><span className="font-semibold">To:</span> {props.card.data.to}</p>
        <p><span className="font-semibold">Subject:</span> {props.card.data.subject}</p>
        <label className="block font-semibold">
          Body
          <textarea
            className="focus-ring mt-1 min-h-32 w-full resize-y rounded-md border border-slate-200 bg-slate-50 p-2 font-normal leading-5"
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          className="focus-ring rounded-lg bg-slate-950 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 active:bg-slate-900 disabled:opacity-50"
          disabled={props.busy !== null}
          onClick={() =>
            props.runAction("Sending email", async () => {
              const result = await postJson<{ message: string }>("/api/gmail/send-reply", {
                ...props.card.data,
                body
              });
              setStatus("sent");
              await props.refreshWithToast(result.message || "Email sent.");
            })
          }
        >
          Send
        </button>
        <button
          className="focus-ring rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
          disabled={props.busy !== null}
          onClick={() => setStatus("cancelled")}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function CalendarEventCardView(props: {
  card: UiCalendarEventCard;
  busy: string | null;
  runAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  refreshWithToast: (text: string) => Promise<void>;
}) {
  const [status, setStatus] = useState<"open" | "done" | "cancelled">("open");
  const [doneText, setDoneText] = useState("");
  const { card } = props;
  const destructive = card.mode === "delete";
  const verb =
    card.mode === "delete" ? "Delete" : card.mode === "reschedule" ? "Reschedule" : "Add to calendar";

  if (status === "cancelled") return null;
  if (status === "done") {
    return (
      <div className="rounded-lg border border-teal-200 bg-teal-50 p-3 text-xs text-teal-900">
        {doneText || "Calendar updated."}
      </div>
    );
  }

  return (
    <div
      className={cx(
        "rounded-lg border p-3 text-slate-800",
        destructive ? "border-red-200 bg-red-50/60" : "border-indigo-200 bg-indigo-50/60"
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold">{card.title}</p>
        <span
          className={cx(
            "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
            destructive ? "bg-red-100 text-red-700" : "bg-indigo-100 text-indigo-700"
          )}
        >
          {card.mode === "delete" ? "Delete" : card.mode === "reschedule" ? "Reschedule" : "New event"}
        </span>
      </div>
      <p className="mt-1 text-xs text-slate-500">{card.summary}</p>
      <div className="mt-3 space-y-1 text-xs">
        <p><span className="font-semibold">Event:</span> {card.data.summary}</p>
        {card.data.startDateTime && (
          <p><span className="font-semibold">When:</span> {formatCardDateTime(card.data.startDateTime)}</p>
        )}
        {card.data.attendees.length > 0 && (
          <p><span className="font-semibold">Attendees:</span> {card.data.attendees.join(", ")}</p>
        )}
        {card.mode === "create" && (
          <p><span className="font-semibold">Video:</span> Google Meet link added on confirm</p>
        )}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          className={cx(
            "focus-ring rounded-lg px-3 py-2 text-xs font-semibold text-white transition-colors disabled:opacity-50",
            destructive
              ? "bg-red-600 hover:bg-red-700 active:bg-red-800"
              : "bg-slate-950 hover:bg-slate-800 active:bg-slate-900"
          )}
          disabled={props.busy !== null}
          onClick={() =>
            props.runAction("Updating calendar", async () => {
              const result = await postJson<{ message: string }>("/api/assistant/confirm-action", {
                action:
                  card.mode === "reschedule" ? "reschedule_calendar_event" : "create_calendar_event",
                data: card.data
              });
              setDoneText(result.message || "Calendar updated.");
              setStatus("done");
              await props.refreshWithToast(result.message || "Calendar updated.");
            })
          }
        >
          {verb}
        </button>
        <button
          className="focus-ring rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
          disabled={props.busy !== null}
          onClick={() => setStatus("cancelled")}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function ExecShieldAssistant(props: {
  message: Message | null;
  draft: { id: string | null; body: string };
  selectedDraftId: string | null;
  busy: string | null;
  setDraftBodies: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  setSelectedDrafts: React.Dispatch<React.SetStateAction<Record<string, string | null>>>;
  onSelectEmail: (id: string) => void;
  runAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  refreshWithToast: (text: string) => Promise<void>;
  setToast: React.Dispatch<React.SetStateAction<Toast>>;
}) {
  const { message } = props;
  const [chatText, setChatText] = useState("");
  const [messages, setMessages] = useState<AssistantChatMessage[]>([]);
  const [dismissedSuggestions, setDismissedSuggestions] = useState<Set<string>>(new Set());
  const [sessionState, setSessionState] = useState<AssistantSessionState>({});
  const [sendConfirmation, setSendConfirmation] = useState<AssistantActionPreview | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const suggestionsVisible = !messages.some((item) => item.role === "user");

  useEffect(() => {
    if (!message?.id) return;
    setSessionState((current) => ({
      ...current,
      selectedEmailId: message.id,
      lastReferencedEmailId: message.id
    }));
  }, [message?.id]);

  function resizeAssistantInput(element: HTMLTextAreaElement | null) {
    if (!element) return;
    element.style.height = "0px";
    element.style.height = `${Math.min(element.scrollHeight, 168)}px`;
  }

  function clearChat() {
    setMessages([]);
    setDismissedSuggestions(new Set());
    setSessionState({
      selectedEmailId: message?.id ?? null,
      lastReferencedEmailId: message?.id ?? null
    });
    setChatText("");
    requestAnimationFrame(() => resizeAssistantInput(inputRef.current));
  }

  function rememberSearchResults(results: AssistantSearchResult[]) {
    setSessionState((current) => ({
      ...current,
      lastIntent: "search_results",
      lastSearchResults: results.map((result) => ({
        emailMessageId: result.emailMessageId,
        sender: result.sender,
        senderEmail: result.senderEmail,
        subject: result.subject,
        snippet: result.summary,
        receivedAt: result.receivedAt,
        reason: result.reason
      })),
      lastReferencedEmailId:
        results.length === 1 ? results[0].emailMessageId : current.lastReferencedEmailId
    }));
  }

  function rememberPreview(preview: AssistantActionPreview) {
    setSessionState((current) => ({
      ...current,
      pendingAction: preview,
      lastIntent: preview.action,
      lastReferencedEmailId: preview.data.emailMessageId ?? current.lastReferencedEmailId
    }));
  }

  async function sendAssistantMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || props.busy !== null) return;
    const userMessage: AssistantChatMessage = {
      id: `${Date.now()}-user`,
      role: "user",
      text: trimmed
    };
    setMessages((current) => [...current, userMessage]);
    setChatText("");
    requestAnimationFrame(() => resizeAssistantInput(inputRef.current));

    await props.runAction("Asking ExecShield", async () => {
      const response = await postJson<AssistantChatResponse>("/api/assistant/chat", {
        message: trimmed,
        selectedEmailId: message?.id ?? sessionState.selectedEmailId ?? null,
        sessionState: {
          ...sessionState,
          selectedEmailId: message?.id ?? sessionState.selectedEmailId ?? null
        },
        history: messages.slice(-10).map((item) => ({ role: item.role, content: item.text }))
      });
      const assistantMessage: AssistantChatMessage = {
        id: `${Date.now()}-assistant`,
        role: "assistant",
        text:
          response.type === "action_preview"
            ? response.summary
            : response.type === "search_results"
              ? response.message
            : response.type === "cards"
              ? response.message
            : response.type === "clarification" && (response.options?.length ?? 0) > 0
              ? `${response.message}\n${response.options?.map((option) => `- ${option.label}`).join("\n")}`
              : response.message,
        preview: response.type === "action_preview" ? response : undefined,
        results: response.type === "search_results" ? response.results : undefined,
        cards: response.type === "cards" ? response.cards : undefined
      };
      setMessages((current) => [...current, assistantMessage]);
      if (response.type === "search_results") rememberSearchResults(response.results);
      if (response.type === "action_preview") rememberPreview(response);
      if (response.type === "answer" && response.clearPendingAction) {
        setMessages((current) => current.map((item) => (item.preview ? { ...item, preview: undefined } : item)));
        setSessionState((current) => ({ ...current, pendingAction: null }));
      }
      props.setToast(null);
    });
  }

  async function sendPreview(preview: AssistantActionPreview) {
    await props.runAction("Sending email", async () => {
      const result = await postJson<{ message: string; sentMessageId: string | null }>(
        "/api/gmail/send-reply",
        preview.data
      );
      setSendConfirmation(null);
      setMessages((current) =>
        current.map((item) =>
          item.preview === preview
            ? {
                ...item,
                text: result.message || "Email sent.",
                preview: undefined
              }
            : item
        )
      );
      setSessionState((current) => ({ ...current, pendingAction: null }));
      await props.refreshWithToast(result.message || "Email sent.");
    });
  }

  function updatePreviewBody(messageId: string, body: string) {
    setMessages((current) =>
      current.map((item) =>
        item.id === messageId && item.preview
          ? {
              ...item,
              preview: {
                ...item.preview,
                data: { ...item.preview.data, body }
              }
            }
          : item
      )
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold">ExecShield Assistant</h3>
        <button
          className="focus-ring rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 disabled:opacity-50"
          disabled={messages.length === 0 || props.busy !== null}
          onClick={clearChat}
        >
          New chat
        </button>
      </div>
      <div className="mt-3 space-y-2">
        {messages.length > 0 && (
          messages.map((item) => (
            <div
              key={item.id}
              className={cx(
                "rounded-lg p-3 text-sm leading-6",
                item.role === "user" ? "bg-slate-950 text-white" : "bg-slate-50 text-slate-800"
              )}
            >
              {item.role === "assistant" ? (
                <AssistantMarkdown text={item.text} />
              ) : (
                <p className="whitespace-pre-wrap">{item.text}</p>
              )}
              {item.results && item.results.length > 0 && (
                <div className="mt-3 space-y-2">
                  {item.results.map((result) => (
                    <button
                      key={result.emailMessageId}
                      className="focus-ring block w-full rounded-lg border border-slate-200 bg-white p-3 text-left text-slate-800"
                      onClick={() => {
                        props.onSelectEmail(result.emailMessageId);
                        setSessionState((current) => ({
                          ...current,
                          selectedEmailId: result.emailMessageId,
                          lastReferencedEmailId: result.emailMessageId
                        }));
                      }}
                    >
                      <span className="flex items-center justify-between gap-3">
                        <span className="truncate text-sm font-semibold">{result.sender}</span>
                        <span className="shrink-0 text-xs text-slate-500">
                          {result.receivedAt ? formatTime(result.receivedAt) : ""}
                        </span>
                      </span>
                      <span className="mt-1 block truncate text-sm">{result.subject}</span>
                      {result.summary && (
                        <span className="mt-1 block truncate text-xs text-slate-500">{result.summary}</span>
                      )}
                      {result.reason && (
                        <span className="mt-2 block text-xs font-medium text-teal-700">{result.reason}</span>
                      )}
                      {item.results?.length === 1 && (
                        <span className="mt-2 block text-xs font-semibold text-slate-500">
                          Using this email as context.
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
              {item.preview && (
                <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3 text-slate-800">
                  <p className="text-sm font-semibold">{item.preview.title}</p>
                  <p className="mt-1 text-xs text-slate-500">{item.preview.summary}</p>
                  <div className="mt-3 space-y-2 text-xs">
                    <p><span className="font-semibold">To:</span> {item.preview.data.to}</p>
                    <p><span className="font-semibold">Subject:</span> {item.preview.data.subject}</p>
                    <label className="block font-semibold">
                      Body
                      <textarea
                        className="focus-ring mt-1 min-h-32 w-full resize-y rounded-md border border-slate-200 bg-slate-50 p-2 font-normal leading-5"
                        value={item.preview.data.body}
                        onChange={(event) => updatePreviewBody(item.id, event.target.value)}
                      />
                    </label>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      className="focus-ring rounded-lg bg-slate-950 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 active:bg-slate-900 disabled:opacity-50"
                      disabled={props.busy !== null}
                      onClick={() => setSendConfirmation(item.preview!)}
                    >
                      Send Reply
                    </button>
                    <button
                      className="focus-ring rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
                      onClick={(event) => {
                        const textarea = event.currentTarget
                          .closest("div")
                          ?.parentElement?.querySelector("textarea");
                        textarea?.focus();
                      }}
                    >
                      Edit Draft
                    </button>
                    <button
                      className="focus-ring rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
                      onClick={() =>
                        setMessages((current) => current.filter((messageItem) => messageItem.id !== item.id))
                      }
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {item.cards && item.cards.length > 0 && (
                <div className="mt-3 space-y-3">
                  {item.cards.map((card, index) =>
                    card.type === "email_draft" ? (
                      <EmailDraftCardView
                        key={index}
                        card={card}
                        busy={props.busy}
                        runAction={props.runAction}
                        refreshWithToast={props.refreshWithToast}
                      />
                    ) : (
                      <CalendarEventCardView
                        key={index}
                        card={card}
                        busy={props.busy}
                        runAction={props.runAction}
                        refreshWithToast={props.refreshWithToast}
                      />
                    )
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>
      {suggestionsVisible && (
        <div className="mt-3 flex flex-wrap gap-2">
          {assistantSuggestions(message)
          .filter((prompt) => !dismissedSuggestions.has(prompt))
          .slice(0, 4)
          .map((prompt) => (
          <span
            key={prompt}
            className="relative inline-flex items-center rounded-full border border-slate-200 bg-slate-50 pr-6 text-xs text-slate-600"
          >
            <button
              className="focus-ring rounded-full px-3 py-1 disabled:opacity-50"
              disabled={props.busy !== null}
              onClick={() => sendAssistantMessage(prompt)}
            >
              {prompt}
            </button>
            <button
              className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border border-slate-200 bg-white text-[10px] font-semibold text-slate-400 opacity-70 hover:text-slate-700 hover:opacity-100"
              aria-label={`Dismiss ${prompt}`}
              onClick={() =>
                setDismissedSuggestions((current) => {
                  const next = new Set(current);
                  next.add(prompt);
                  return next;
                })
              }
            >
              x
            </button>
          </span>
          ))}
        </div>
      )}
      <div className="mt-3 flex items-end gap-2">
        <textarea
          ref={inputRef}
          rows={1}
          className="focus-ring max-h-[168px] min-h-[52px] min-w-0 flex-1 resize-none overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 px-3 py-3 text-sm leading-5"
          placeholder="Ask ExecShield about your inbox..."
          value={chatText}
          onChange={(event) => {
            setChatText(event.target.value);
            resizeAssistantInput(event.currentTarget);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              sendAssistantMessage(chatText);
            }
          }}
        />
        <button
          className="focus-ring rounded-lg bg-slate-950 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
          disabled={!chatText.trim() || props.busy !== null}
          onClick={() => sendAssistantMessage(chatText)}
        >
          Ask
        </button>
      </div>
      {sendConfirmation && (
        <SendConfirmationModal
          preview={sendConfirmation}
          busy={props.busy}
          onCancel={() => setSendConfirmation(null)}
          onSend={() => sendPreview(sendConfirmation)}
        />
      )}
    </div>
  );
}

function SendConfirmationModal(props: {
  preview: AssistantActionPreview;
  busy: string | null;
  onCancel: () => void;
  onSend: () => void;
}) {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/40 p-4">
      <section className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold">Send email?</h2>
            <p className="mt-1 text-sm text-slate-500">Review this message before sending.</p>
          </div>
          <button
            className="focus-ring rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700"
            disabled={props.busy !== null}
            onClick={props.onCancel}
          >
            Cancel
          </button>
        </div>
        <div className="mt-4 space-y-3 text-sm">
          <div>
            <p className="text-xs font-semibold uppercase text-slate-500">To</p>
            <p className="mt-1 break-words rounded-lg bg-slate-50 p-3">{props.preview.data.to}</p>
          </div>
          <div>
            <p className="text-xs font-semibold uppercase text-slate-500">Subject</p>
            <p className="mt-1 break-words rounded-lg bg-slate-50 p-3">{props.preview.data.subject}</p>
          </div>
          <div>
            <p className="text-xs font-semibold uppercase text-slate-500">Body</p>
            <div className="mt-1 max-h-80 overflow-y-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 leading-6">
              {props.preview.data.body}
            </div>
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            className="focus-ring rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700"
            disabled={props.busy !== null}
            onClick={props.onCancel}
          >
            Cancel
          </button>
          <button
            className="focus-ring rounded-lg bg-slate-950 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
            disabled={props.busy !== null}
            onClick={props.onSend}
          >
            {props.busy === "Sending email" ? "Sending..." : "Send Reply"}
          </button>
        </div>
      </section>
    </div>
  );
}

function ComposeModal(props: {
  connected: boolean;
  busy: string | null;
  runAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  refreshWithToast: (text: string) => Promise<void>;
  setToast: React.Dispatch<React.SetStateAction<Toast>>;
  onClose: () => void;
}) {
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [instruction, setInstruction] = useState("");

  function validateDraft() {
    if (!props.connected) return "Connect Gmail first.";
    if (!to.trim() || !subject.trim() || !body.trim()) {
      return "To, subject, and body are required.";
    }
    return null;
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/40 p-4">
      <section className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold">Compose new email</h2>
            <p className="mt-1 text-sm text-slate-500">Create a Gmail draft. Nothing is sent.</p>
          </div>
          <button
            className="focus-ring rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700"
            onClick={props.onClose}
          >
            Cancel
          </button>
        </div>

        <div className="mt-4 space-y-3">
          {!props.connected && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-900">
              Connect Gmail first.
            </p>
          )}
          <label className="block text-sm font-semibold text-slate-700">
            To
            <input
              className="focus-ring mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal"
              value={to}
              onChange={(event) => setTo(event.target.value)}
              placeholder="person@example.com"
            />
          </label>
          <label className="block text-sm font-semibold text-slate-700">
            Subject
            <input
              className="focus-ring mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              placeholder="Subject"
            />
          </label>
          <label className="block text-sm font-semibold text-slate-700">
            Ask ExecShield to write this email
            <textarea
              className="focus-ring mt-1 min-h-20 w-full resize-y rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal"
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
              placeholder="Write a professional email asking Ahmed to reschedule the interview to 12:00."
            />
          </label>
          <label className="block text-sm font-semibold text-slate-700">
            Body
            <textarea
              className="focus-ring mt-1 min-h-48 w-full resize-y rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-normal leading-6"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder="Write your email..."
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <PanelButton
            variant="light"
            disabled={!instruction.trim() || props.busy !== null}
            onClick={() =>
              props.runAction("Generating email", async () => {
                const result = await postJson<{ to: string; subject: string; body: string }>(
                  "/api/compose/generate",
                  {
                    instruction,
                    to,
                    subject
                  }
                );
                setTo(result.to || to);
                setSubject(result.subject || subject);
                setBody(result.body);
                props.setToast({ type: "success", text: "Email generated. Review before creating a draft." });
              })
            }
          >
            Generate email
          </PanelButton>
          <PanelButton
            disabled={props.busy !== null}
            title="Create a draft in Gmail. Nothing is sent."
            onClick={() => {
              const validation = validateDraft();
              if (validation) {
                props.setToast({ type: "error", text: validation });
                return;
              }
              props.runAction("Creating Gmail draft", async () => {
                const result = await postJson<{ gmailUrl: string }>("/api/gmail/create-new-draft", {
                  to,
                  subject,
                  body
                });
                await props.refreshWithToast("Gmail draft created.");
                window.open(result.gmailUrl, "_blank", "noopener,noreferrer");
                props.onClose();
              });
            }}
          >
            Create Gmail draft
          </PanelButton>
          <PanelButton variant="light" onClick={props.onClose}>
            Cancel
          </PanelButton>
        </div>
      </section>
    </div>
  );
}

function ConnectEmpty() {
  return (
    <div className="p-8">
      <div className="mx-auto max-w-xl rounded-xl border border-slate-200 bg-[#fbfaf7] p-6 text-center">
        <h2 className="text-xl font-semibold">Connect Gmail to start triaging your inbox.</h2>
        <ul className="mx-auto mt-4 max-w-sm space-y-2 text-left text-sm text-slate-600">
          <li>Pull recent emails</li>
          <li>Rank by attention needed</li>
          <li>Flag risky messages</li>
          <li>Draft replies with approval</li>
        </ul>
        <a
          className="focus-ring mt-5 inline-flex rounded-lg bg-slate-950 px-4 py-2 text-sm font-semibold text-white"
          href="/api/auth/google"
        >
          Connect Gmail
        </a>
      </div>
    </div>
  );
}

function CenterEmpty({ title, body }: { title: string; body: string }) {
  return (
    <div className="p-8 text-center">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-slate-500">{body}</p>
    </div>
  );
}

function Detail({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      <p className="text-xs font-semibold uppercase text-slate-500">{label}</p>
      <p className="mt-1 break-words text-sm text-slate-800">{value || "None"}</p>
    </div>
  );
}

function GmailBadge({
  connected,
  busy,
  onDisconnect
}: {
  connected: boolean;
  busy: string | null;
  onDisconnect: () => void;
}) {
  return (
    <div className="flex items-center overflow-hidden rounded-full border border-slate-200 bg-white text-xs font-semibold shadow-sm">
      <span
        className={cx(
          "px-3 py-1",
          connected ? "bg-teal-50 text-teal-700" : "bg-amber-50 text-amber-700"
        )}
      >
        Gmail {connected ? "connected" : "disconnected"}
      </span>
      {connected ? (
        <button
          className="focus-ring px-3 py-1 text-slate-700 disabled:opacity-50"
          disabled={busy !== null}
          onClick={onDisconnect}
        >
          Disconnect
        </button>
      ) : (
        <a className="focus-ring px-3 py-1 text-slate-700" href="/api/auth/google">
          Connect
        </a>
      )}
    </div>
  );
}

function DisconnectGmailModal(props: {
  busy: string | null;
  onCancel: () => void;
  onDisconnect: () => void;
}) {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/40 p-4">
      <section className="w-full max-w-md rounded-xl bg-white p-5 shadow-2xl">
        <h2 className="text-lg font-semibold">Disconnect Gmail?</h2>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          This will remove local Gmail access tokens. Synced email records will remain unless you clear cache.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            className="focus-ring rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700"
            disabled={props.busy !== null}
            onClick={props.onCancel}
          >
            Cancel
          </button>
          <button
            className="focus-ring rounded-lg bg-slate-950 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
            disabled={props.busy !== null}
            onClick={props.onDisconnect}
          >
            Disconnect
          </button>
        </div>
      </section>
    </div>
  );
}

function LabelPill({
  children,
  tone
}: {
  children: React.ReactNode;
  tone: "red" | "teal" | "blue" | "purple" | "indigo" | "slate" | "muted" | "danger";
}) {
  return (
    <span
      className={cx(
        "rounded-full px-2 py-0.5 text-xs font-semibold",
        tone === "red" && "bg-red-50 text-red-700",
        tone === "teal" && "bg-teal-50 text-teal-700",
        tone === "blue" && "bg-blue-50 text-blue-700",
        tone === "purple" && "bg-purple-50 text-purple-700",
        tone === "indigo" && "bg-indigo-50 text-indigo-700",
        tone === "slate" && "bg-slate-100 text-slate-700",
        tone === "muted" && "bg-stone-100 text-stone-600",
        tone === "danger" && "bg-red-50 text-red-700"
      )}
    >
      {children}
    </span>
  );
}

function PanelButton({
  children,
  disabled,
  onClick,
  title,
  variant = "dark"
}: {
  children: React.ReactNode;
  disabled?: boolean;
  onClick: () => void;
  title?: string;
  variant?: "dark" | "light" | "teal";
}) {
  return (
    <button
      className={cx(
        "focus-ring rounded-lg px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50",
        variant === "dark" && "bg-slate-950 text-white",
        variant === "light" && "border border-slate-200 bg-white text-slate-800",
        variant === "teal" && "bg-teal-700 text-white"
      )}
      disabled={disabled}
      title={title}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function ToastCard({ toast }: { toast: Exclude<Toast, null> }) {
  return (
    <div
      className={cx(
        "m-3 rounded-lg border px-4 py-3 text-sm font-medium",
        toast.type === "error" && "border-red-200 bg-red-50 text-red-800",
        toast.type === "success" && "border-teal-200 bg-teal-50 text-teal-900",
        toast.type === "info" && "border-slate-200 bg-slate-50 text-slate-700"
      )}
    >
      {toast.text}
    </div>
  );
}

function labelForFilter(filter: FilterKey) {
  return (
    {
      inbox: "Inbox",
      drafts: "Drafts",
      sent: "Sent",
      done: "Done",
      to_respond: "To respond",
      decision_needed: "Decision needed",
      delegate: "Delegate",
      fyi: "FYI",
      meeting_update: "Meeting update",
      follow_up: "Follow up",
      risk_flagged: "Risk flagged",
      task: "Task"
    } satisfies Record<FilterKey, string>
  )[filter];
}
