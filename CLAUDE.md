# CLAUDE.md — ExecShield

> Read this fully before making changes. It encodes architecture decisions and
> hard-won lessons. If you're about to add a regex router or an "intent
> classifier," stop — that's the exact anti-pattern we rebuilt away from (see
> **Non-negotiables**).

## What this is

ExecShield is an AI email agent that triages a busy executive's Gmail inbox and
acts on tasks through a chat assistant. The UI is a three-pane mail client:
category labels (left), email list (middle), and a chat assistant (right) that
can search, summarize, draft, send (with confirmation), and — Phase 2 — manage
the calendar.

One-line pitch: *"an assistant that triages your inbox and does tasks for you."*

## Tech stack

| Layer        | Choice |
| ------------ | ------ |
| Framework    | Next.js 15.5 (App Router) + React 18, TypeScript (strict) |
| Styling      | Tailwind CSS 3.4 |
| Database     | SQLite via Prisma 5.22 (`prisma/dev.db`) |
| Email        | Gmail API via `googleapis`, OAuth2 (read/compose/send scopes) |
| AI gateway   | OpenRouter (OpenAI-compatible); pluggable provider layer also supports Gemini + a mock |
| Agent model  | `deepseek/deepseek-v4-flash` (tool calling; cheap, supports `tools`) |
| Triage model | `deepseek/deepseek-v4-flash` |
| Secrets      | Env vars; refresh token encrypted at rest (`TOKEN_ENCRYPTION_KEY`) |

## Architecture

**Inbox pipeline:** Gmail OAuth → sync messages into SQLite → AI triage
classifies each email (priority, bucket, label, risk, tasks, follow-up) →
dashboard renders the labeled inbox.

**Assistant chat flow** (do not bypass any layer):

```
dashboard.tsx (chat box)
  → POST /api/assistant/chat        (message + selectedEmail + sessionState + history)
  → runAssistantEngine()            (engine.ts)
  → runAssistantAgent()             (agent.ts)        ← the tool-calling loop
  → OpenRouterProvider.runAgentChat()                 ← GPT-4.1 with `tools`
  → tools execute (agent-tools.ts) against DB/Gmail
  → result mapped to a UI response (answer / search results / draft card)
```

The agent loop is bounded (`MAX_STEPS` in `agent.ts`): the model selects tools,
the backend executes them, results are fed back, and it repeats until the model
returns a final answer or proposes confirmation cards.

**Provider abstraction** (`provider.ts`): a single `AIProvider` interface with
OpenRouter / Gemini / Mock implementations. Models are swappable via env vars
**without touching callers** — never hardcode a model or provider in a caller.
The agent loop additionally requires a `ToolCallingProvider` (today: OpenRouter
only), resolved via `getToolCallingProvider()`.

## Key files (single source of truth)

- `src/lib/assistant/agent-tools.ts` — **the** definition of every agent tool.
  Tools are typed and authoritative. To change what the agent can do, change this
  file; don't add capability anywhere else.
- `src/lib/assistant/agent.ts` — the tool-calling loop. Chains tools across steps,
  injects conversation history, gates side-effectful tools behind cards.
- `src/lib/assistant/engine.ts` — entry point that wraps the agent and maps
  results to UI responses.
- `src/lib/ai/provider.ts` — the swappable AI provider interface + resolvers.
- `src/lib/ai/openrouter.ts` — OpenRouter implementation incl. `runAgentChat`.
- `src/lib/ai/types.ts` — shared AI/agent types (`AgentMessage`, tool defs, etc.).
- `src/components/dashboard.tsx` — three-pane UI, chat box, draft card, modal.

Current tools: `search_emails`, `list_emails`, `get_email`, `categorize_email`,
`draft_email`, `get_calendar_events`, `create_calendar_event`,
`reschedule_calendar_event`. Calendar tools live in `src/lib/calendar/calendar.ts`;
write actions (`create`/`reschedule`) return a `CalendarEventCard` confirmed in
the UI and executed via `/api/assistant/confirm-action`.

## Non-negotiables (these are the lessons; don't regress them)

1. **No regex routers. No single-shot text→JSON intent classifier.** The original
   assistant was a ~5-layer regex router with an intent-classifier fallback. Slight
   rewordings hit different branches, forcing the user to repeat themselves 2–3×.
   The model was never the problem — the architecture was. Everything routes
   through genuine tool calling now. Keep it that way.
   - *Reality check:* the old deterministic stack still lives in `engine.ts`
     (`runDeterministicTool`, `handleRescheduleWorkflow`, `runModelTool`, etc.) but
     **only** as `runLegacyFallback`, reached when the agent throws a non-provider
     error. It is a safety net, not a path to build on. Do not route normal
     requests through it, and do not "reuse" its regexes for new features.
2. **Every send goes draft → confirm → execute.** No email is ever sent without an
   explicit user confirmation step surfaced as a card/modal in the UI. `draft_email`
   only *prepares*; sending happens after the user clicks Send.
3. **Never invent recipient addresses.** If an address isn't known from the
   thread/context, the agent asks or looks it up — it does not guess.
4. **Conversation history is always passed in.** Follow-ups like "yes", "reply to
   it", "the second one" are resolved from context, not keyword matching. The
   transcript flows dashboard.tsx → chat route → engine → agent. Don't add keyword
   hacks to handle these.
5. **Models are swapped via env, not code.** Respect the provider abstraction.

## Adding a new tool (the standard workflow)

1. Define the tool with a strict typed schema in `agent-tools.ts` (this is the
   contract the model sees). Validate every input there.
2. Implement the execution against DB/Gmail/Calendar inside that tool's handler.
3. If the tool is side-effectful (sends, reschedules, deletes, creates), it must
   return a **proposal card** (`requiresConfirmation: true`) that the UI renders for
   approval — execution happens only after the user confirms. Read-only tools
   return data that is fed straight back into the loop.
4. Map the result to a UI response type in `engine.ts`.
5. Add/extend the inline card component in `dashboard.tsx` if a new card type is
   needed.

## Environment variables

Set in `.env.local` (see `.env.example` for the template). Never commit real keys.

| Var | Purpose |
| --- | --- |
| `DATABASE_URL` | SQLite path (`file:./dev.db`) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` | Gmail OAuth |
| `TOKEN_ENCRYPTION_KEY` | 32-byte hex key; encrypts the stored refresh token |
| `AI_PROVIDER` | `openrouter` \| `gemini` \| `mock` |
| `OPENROUTER_API_KEY` | OpenRouter key |
| `OPENROUTER_MODEL` | Triage model (`deepseek/deepseek-v4-flash`) |
| `ASSISTANT_MODEL` | Agent/chat tool-calling model (`deepseek/deepseek-v4-flash`). Must support `tools`. GPT-4.1 works too but its per-request credit reservation is too high for a small pay-as-you-go balance (→ HTTP 402) |
| `ASSISTANT_MAX_TOKENS` | Output cap per agent turn (default 1500) — keeps each call affordable |
| `OPENROUTER_SITE_URL` / `OPENROUTER_APP_NAME` | OpenRouter attribution headers |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | Used only when `AI_PROVIDER=gemini` |
| `ENABLE_CALENDAR` | `false` until Phase 2 calendar scope is granted |

## Design system

- UI components come from **shadcn/ui**, generated as **editable source we own**
  into `src/components/ui/` — edit them directly.
- Installed with the Tailwind v3-compatible CLI (`shadcn@2.1.8`), **not**
  `shadcn@latest` (which is Tailwind v4 / React 19 first and would violate our
  pinned stack). `cn()` lives in `src/lib/utils.ts`; config in `components.json`.
- Theme tokens are **HSL** CSS variables in `src/app/globals.css`, mapped in
  `tailwind.config.ts` as `hsl(var(--token))`. Keep the two consistent — do **not**
  reintroduce OKLCH values (they break the `hsl()` wrapper and render wrong).
- Our custom `shield` palette and `.focus-ring` predate shadcn and stay in place.
- The **impeccable** design skill is installed at `.claude/skills/impeccable/`
  (commands `/impeccable audit`, `/impeccable polish`, etc.). It also registers a
  PostToolUse design-detector hook via `.claude/settings.json`.

## Conventions

- TypeScript strict everywhere.
- Validate all tool inputs (typed schemas in `agent-tools.ts` are the gate).
- Dates stored UTC, displayed in the user's timezone.
- Surface errors to the user in the chat UI, not console-only. Hard provider
  errors (bad key, no credits, unavailable model) are surfaced verbatim instead of
  silently degrading.
- Encrypted refresh token at rest; never log secrets or tokens.
- **UI components come from shadcn/ui (in `src/components/ui/`) — extend those; do
  not introduce another component library.**
- **Run `/impeccable audit` and `/impeccable polish` on any UI change before
  shipping.**

## Commands

```bash
npm run dev        # local dev (port 3000)
npm run build
npm run typecheck  # tsc --noEmit — run before considering a change done
npm run lint
npx prisma studio  # inspect the local SQLite DB
npx prisma migrate dev
```

## Verifying a change

1. `npm run typecheck` and `npm run lint` must be clean.
2. Smoke-test the agent against the running server, e.g.:
   ```bash
   curl -s -X POST http://localhost:3000/api/assistant/chat \
     -H "Content-Type: application/json" \
     -d '{"message":"find my most recent emails"}'
   ```
   A reply that looks like the legacy heuristics (e.g. a canned "no emails today")
   usually means the agent threw and fell back — check the server log for
   `[assistant-engine] agent failed`.

## Troubleshooting

- **`ENOENT ... .next/server/app/page.js` / `ERR_CONNECTION_REFUSED`** — corrupted
  build cache, usually from running two dev servers against the same `.next` or
  killing one mid-compile. Fix: stop the dev server, delete `.next`, `npm run dev`.
  Only run one dev server at a time.
- **HTTP 402 from OpenRouter** — out of credits. GPT-4.1 reserves credit for its
  max output unless `max_tokens` is capped (it is). Top up the OpenRouter balance
  before a demo; a near-empty key will fail mid-conversation.

## Current state

- ✅ Phase 1 (real tool-calling agent) + conversation-memory fix: complete,
  typechecked, lint-clean, live-tested against the real inbox.
- ⚠️ OpenRouter credits run low — GPT-4.1 returns HTTP 402 when the balance is
  empty. `max_tokens` is capped to survive a small balance; top up before demos.
- ✅ Phase 2 (Google Calendar) complete and live-tested: read (schedule/meeting
  queries combine calendar + email), plus create/reschedule via confirmation
  cards. `calendar.events` scope is in `GMAIL_SCOPES`; the user has reconnected.
- ✅ Chat renders markdown (react-markdown). Top bar simplified to Sync + status.

## Roadmap

**Phase 2 — Google Calendar + 3 workflows (next up)**

- Add calendar tools to `agent-tools.ts`: `get_calendar_events`,
  `create_calendar_event`, `reschedule_calendar_event` (real Google Calendar API).
- Add the `calendar.events` OAuth scope; user does a one-time reconnect.
- Deliver three workflows end-to-end:
  1. *"What's my schedule today?"* → clean summary.
  2. *"Delegate this to Maria"* → draft delegation email → confirm → send (works today).
  3. *"Reschedule my appointment with Ahmed to June 27 at 10am and add it to my
     calendar"* → chained reschedule email + calendar event, **each** behind its
     own confirmation card.
- Rule for #3: read the calendar before proposing times — never invent a slot.

**Phase 3 — In-chat confirmation UI**

- Reusable `EmailDraftCard` (exists) + new `CalendarEventCard`, rendered inline,
  supporting **multiple cards per turn** (the reschedule workflow emits an email
  card and an event card together).

**Definition of done:** the user types each of the three requests **once** and the
agent reliably executes it — with confirmation — on the first try.
