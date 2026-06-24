import Link from "next/link";
import { prisma } from "@/lib/db/prisma";
import { getSetupStatus } from "@/lib/setup/status";
import { SetupAssistantSearchDebug, SetupAssistantTest } from "@/components/setup-assistant-test";

function StatusRow({ label, ok }: { label: string; ok: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-slate-200 py-3 last:border-b-0">
      <span className="text-sm font-medium text-slate-700">{label}</span>
      <span
        className={
          ok
            ? "rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800"
            : "rounded-full border border-red-200 bg-red-50 px-3 py-1 text-xs font-semibold text-red-700"
        }
      >
        {ok ? "configured" : "missing"}
      </span>
    </div>
  );
}

function Card({
  title,
  children
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold text-slate-950">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export default async function SetupPage() {
  const setup = await getSetupStatus();
  const recentEmails = await prisma.emailMessage.findMany({
    orderBy: { createdAt: "desc" },
    take: 10,
    select: {
      gmailMessageId: true,
      senderEmail: true,
      subject: true,
      receivedAt: true,
      createdAt: true
    }
  });
  const missing = [
    ...setup.missingGoogle,
    ...setup.missingGemini,
    ...setup.missingOpenRouter
  ];

  return (
    <main className="min-h-screen bg-[#eef3f8] px-4 py-6 text-slate-950 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl">
        <nav className="mb-6 flex items-center justify-between">
          <Link className="text-sm font-semibold text-teal-800" href="/">
            Back to dashboard
          </Link>
          <span className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-600">
            Setup checklist
          </span>
        </nav>

        <div className="rounded-xl bg-slate-950 p-6 text-white shadow-xl">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-teal-300">
            ExecShield
          </p>
          <h1 className="mt-2 text-3xl font-semibold">Setup & diagnostics</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-300">
            Use this page to verify Gmail OAuth, AI provider, Prisma, and local SQLite
            readiness. Secret values are never shown here.
          </p>
        </div>

        {missing.length > 0 && (
          <section className="mt-5 rounded-lg border border-amber-200 bg-amber-50 p-5 text-amber-950">
            <h2 className="text-lg font-semibold">Setup required</h2>
            <p className="mt-1 text-sm">Missing environment variables:</p>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-sm font-medium">
              {missing.map((key) => (
                <li key={key}>{key}</li>
              ))}
            </ul>
            <p className="mt-4 text-sm font-semibold">
              After changing `.env.local`, restart the dev server. Next.js will not
              reliably pick up these credentials until `npm run dev` is restarted.
            </p>
          </section>
        )}

        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <Card title="Google OAuth status">
            <StatusRow label="GOOGLE_CLIENT_ID" ok={setup.google.GOOGLE_CLIENT_ID} />
            <StatusRow label="GOOGLE_CLIENT_SECRET" ok={setup.google.GOOGLE_CLIENT_SECRET} />
            <StatusRow label="GOOGLE_REDIRECT_URI" ok={setup.google.GOOGLE_REDIRECT_URI} />
            <StatusRow label="TOKEN_ENCRYPTION_KEY" ok={setup.google.TOKEN_ENCRYPTION_KEY} />
          </Card>

          <Card title="AI provider status">
            <StatusRow label="AI provider configured" ok={setup.ai.configured} />
            <div className="mt-3 rounded-md bg-slate-50 p-3 text-sm text-slate-700">
              Provider: <span className="font-semibold">{setup.ai.provider}</span>
            </div>
            <div className="mt-3 rounded-md bg-slate-50 p-3 text-sm text-slate-700">
              Model: <span className="font-semibold">{setup.ai.model || "not set"}</span>
            </div>
            {setup.ai.provider === "openrouter" ? (
              <>
                <StatusRow
                  label="OPENROUTER_API_KEY"
                  ok={setup.openrouter.OPENROUTER_API_KEY}
                />
                <StatusRow label="OPENROUTER_MODEL" ok={setup.openrouter.OPENROUTER_MODEL} />
              </>
            ) : setup.ai.provider === "gemini" ? (
              <>
                <StatusRow label="GEMINI_API_KEY" ok={setup.gemini.GEMINI_API_KEY} />
                <StatusRow label="GEMINI_MODEL" ok={setup.gemini.GEMINI_MODEL} />
              </>
            ) : (
              <div className="mt-3 rounded-md bg-slate-50 p-3 text-sm text-slate-700">
                Mock provider uses local rules and does not need an API key.
              </div>
            )}
            {setup.ai.lastError && (
              <details className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-800">
                <summary className="cursor-pointer font-semibold">Last AI error</summary>
                <p className="mt-2 break-words">{setup.ai.lastError}</p>
              </details>
            )}
          </Card>

          <Card title="Database status">
            <StatusRow label="SQLite connected" ok={setup.database.sqliteConnected} />
            <StatusRow label="Prisma working" ok={setup.database.prismaWorking} />
            {setup.database.error && (
              <details className="mt-3 rounded-md bg-slate-50 p-3 text-sm text-slate-700">
                <summary className="cursor-pointer font-semibold">Developer details</summary>
                <p className="mt-2 break-words">{setup.database.error}</p>
              </details>
            )}
          </Card>

          <Card title="Gmail status">
            <StatusRow label="Connected" ok={setup.gmail.connected} />
            <div className="mt-3 rounded-md bg-slate-50 p-3 text-sm text-slate-700">
              Last sync:{" "}
              <span className="font-semibold">
                {setup.gmail.lastSyncAt
                  ? new Date(setup.gmail.lastSyncAt).toLocaleString()
                : "No sync yet"}
              </span>
            </div>
            <div className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
              Sending requires the Gmail send scope. If sending fails, disconnect and reconnect Gmail to approve sending.
            </div>
          </Card>
        </div>

        <section className="mt-5 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-semibold">Assistant diagnostics</h2>
          <div className="mt-4 grid gap-3 text-sm text-slate-700 sm:grid-cols-2 lg:grid-cols-3">
            <InfoBox label="Active provider" value={setup.assistant.provider} />
            <InfoBox label="Active model" value={setup.assistant.model || "not set"} />
            <InfoBox label="Last assistant status" value={setup.assistant.status} />
            <InfoBox
              label="Last assistant run"
              value={
                setup.assistant.updatedAt
                  ? new Date(setup.assistant.updatedAt).toLocaleString()
                  : "never"
              }
            />
            <InfoBox label="HTTP status" value={setup.assistant.httpStatus?.toString() ?? "none"} />
            <InfoBox label="Error category" value={setup.assistant.category ?? "none"} />
          </div>
          {setup.assistant.error && (
            <details className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-800">
              <summary className="cursor-pointer font-semibold">Last assistant error</summary>
              <p className="mt-2 break-words">{setup.assistant.error}</p>
            </details>
          )}
          <SetupAssistantTest />
          <SetupAssistantSearchDebug />
        </section>

        <section className="mt-5 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-semibold">Gmail sync diagnostics</h2>
          <div className="mt-4 grid gap-3 text-sm text-slate-700 sm:grid-cols-2 lg:grid-cols-4">
            <InfoBox label="Gmail connected" value={setup.gmail.connected ? "yes" : "no"} />
            <InfoBox
              label="Last sync"
              value={setup.sync.createdAt ? new Date(setup.sync.createdAt).toLocaleString() : "never"}
            />
            <InfoBox label="Last mode" value={setup.sync.mode ?? "none"} />
            <InfoBox label="Last query" value={setup.sync.lastQuery ?? "none"} />
            <InfoBox
              label="Last result"
              value={`fetched ${setup.sync.fetched}, new ${setup.sync.created}, updated ${setup.sync.updated}, cached ${setup.sync.cached}, skipped ${setup.sync.skipped}`}
            />
            <InfoBox
              label="Latest local email"
              value={setup.gmail.lastSyncAt ? new Date(setup.gmail.lastSyncAt).toLocaleString() : "none"}
            />
            <InfoBox
              label="Newest synced"
              value={setup.sync.newestReceivedAt ? new Date(setup.sync.newestReceivedAt).toLocaleString() : "none"}
            />
            <InfoBox
              label="Oldest synced"
              value={setup.sync.oldestReceivedAt ? new Date(setup.sync.oldestReceivedAt).toLocaleString() : "none"}
            />
          </div>
          {setup.sync.error && (
            <details className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-800">
              <summary className="cursor-pointer font-semibold">Last error</summary>
              <p className="mt-2 break-words">{setup.sync.error}</p>
            </details>
          )}
          <div className="mt-5 overflow-x-auto">
            <h3 className="text-sm font-semibold text-slate-800">Last 5 sync logs</h3>
            <table className="mt-3 w-full min-w-[920px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-3">Checked</th>
                  <th className="py-2 pr-3">Mode</th>
                  <th className="py-2 pr-3">Query</th>
                  <th className="py-2 pr-3">Fetched</th>
                  <th className="py-2 pr-3">New</th>
                  <th className="py-2 pr-3">Updated</th>
                  <th className="py-2 pr-3">Cached</th>
                  <th className="py-2 pr-3">Skipped</th>
                  <th className="py-2 pr-3">Newest</th>
                  <th className="py-2 pr-3">Error</th>
                </tr>
              </thead>
              <tbody>
                {setup.recentSyncLogs.length === 0 ? (
                  <tr>
                    <td className="py-4 text-slate-500" colSpan={10}>
                      No sync logs yet.
                    </td>
                  </tr>
                ) : (
                  setup.recentSyncLogs.map((log) => (
                    <tr key={log.id} className="border-b border-slate-100">
                      <td className="py-3 pr-3">{new Date(log.createdAt).toLocaleString()}</td>
                      <td className="py-3 pr-3">{log.mode ?? "none"}</td>
                      <td className="max-w-56 truncate py-3 pr-3">{log.query ?? "none"}</td>
                      <td className="py-3 pr-3">{log.fetched}</td>
                      <td className="py-3 pr-3">{log.created}</td>
                      <td className="py-3 pr-3">{log.updated}</td>
                      <td className="py-3 pr-3">{log.cached}</td>
                      <td className="py-3 pr-3">{log.skipped}</td>
                      <td className="py-3 pr-3">
                        {log.newestReceivedAt ? new Date(log.newestReceivedAt).toLocaleString() : "none"}
                      </td>
                      <td className="max-w-48 truncate py-3 pr-3">{log.error ?? "none"}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="mt-5 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-semibold">Synced email records</h2>
          <p className="mt-1 text-sm text-slate-500">
            Last 10 SQLite records. Email bodies are intentionally hidden.
          </p>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-3">Gmail message ID</th>
                  <th className="py-2 pr-3">Sender</th>
                  <th className="py-2 pr-3">Subject</th>
                  <th className="py-2 pr-3">Received</th>
                  <th className="py-2 pr-3">Created</th>
                </tr>
              </thead>
              <tbody>
                {recentEmails.length === 0 ? (
                  <tr>
                    <td className="py-4 text-slate-500" colSpan={5}>
                      No synced email records yet.
                    </td>
                  </tr>
                ) : (
                  recentEmails.map((email) => (
                    <tr key={email.gmailMessageId} className="border-b border-slate-100">
                      <td className="max-w-48 truncate py-3 pr-3 font-mono text-xs">
                        {email.gmailMessageId}
                      </td>
                      <td className="max-w-52 truncate py-3 pr-3">{email.senderEmail ?? "missing"}</td>
                      <td className="max-w-72 truncate py-3 pr-3">{email.subject ?? "(No subject)"}</td>
                      <td className="py-3 pr-3">{email.receivedAt.toLocaleString()}</td>
                      <td className="py-3 pr-3">{email.createdAt.toLocaleString()}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="mt-5 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-semibold">How to fix Gmail OAuth</h2>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-6 text-slate-700">
            <li>Create Google Cloud project.</li>
            <li>Enable Gmail API.</li>
            <li>Create OAuth Web Client.</li>
            <li>Add redirect URI: `http://localhost:3000/api/auth/google/callback`.</li>
            <li>Add the credentials to `.env.local`.</li>
            <li>Restart the dev server.</li>
          </ol>
        </section>
      </div>
    </main>
  );
}

function InfoBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-slate-50 p-3">
      <p className="text-xs font-semibold uppercase text-slate-500">{label}</p>
      <p className="mt-1 break-words font-semibold text-slate-800">{value}</p>
    </div>
  );
}
