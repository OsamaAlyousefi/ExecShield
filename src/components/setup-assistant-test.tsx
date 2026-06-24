"use client";

import { useState } from "react";

type TestResult = {
  ok: boolean;
  provider: string;
  model: string;
  error?: string;
  category?: string;
  message?: string;
};

export function SetupAssistantTest() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);

  async function runTest() {
    setBusy(true);
    try {
      const response = await fetch("/api/assistant/test", { method: "POST" });
      const data = (await response.json()) as TestResult;
      setResult(data);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3">
      <button
        className="rounded-lg bg-slate-950 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
        disabled={busy}
        onClick={runTest}
      >
        {busy ? "Testing..." : "Test assistant AI"}
      </button>
      {result && (
        <div
          className={
            result.ok
              ? "mt-3 rounded-md bg-teal-50 p-3 text-sm text-teal-900"
              : "mt-3 rounded-md bg-red-50 p-3 text-sm text-red-800"
          }
        >
          <p className="font-semibold">{result.ok ? "Assistant AI test passed" : "Assistant AI test failed"}</p>
          <p className="mt-1">Provider: {result.provider}</p>
          <p>Model: {result.model || "not set"}</p>
          {!result.ok && <p>Error: {result.error ?? result.category ?? "Unknown error"}</p>}
        </div>
      )}
    </div>
  );
}

type DebugCandidate = {
  emailMessageId: string;
  sender: string;
  subject: string;
  receivedAt: string | null;
  reason: string;
  score: number;
  includeReasons: string[];
  excludeReasons: string[];
  inRequestedRange: boolean;
};

type DebugResult = {
  ok: boolean;
  query: string;
  detectedIntent: string;
  dateRange: string;
  dateRangeLabel: string;
  senderQuery: string | null;
  candidates: DebugCandidate[];
};

export function SetupAssistantSearchDebug() {
  const [query, setQuery] = useState("check my email for the last month with possible interviews");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DebugResult | null>(null);

  async function runDebug() {
    setBusy(true);
    try {
      const response = await fetch("/api/assistant/debug-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query })
      });
      const data = (await response.json()) as DebugResult;
      setResult(data);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-4">
      <h3 className="font-semibold">Assistant search debug</h3>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input
          className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="assistant query"
        />
        <button
          className="rounded-lg bg-slate-950 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
          disabled={busy || !query.trim()}
          onClick={runDebug}
        >
          {busy ? "Checking..." : "Debug search"}
        </button>
      </div>
      {result && (
        <div className="mt-4 space-y-3 text-sm">
          <div className="grid gap-2 sm:grid-cols-3">
            <p className="rounded-md bg-white p-2">
              <span className="font-semibold">Intent:</span> {result.detectedIntent}
            </p>
            <p className="rounded-md bg-white p-2">
              <span className="font-semibold">Date range:</span> {result.dateRange}
            </p>
            <p className="rounded-md bg-white p-2">
              <span className="font-semibold">Candidates:</span> {result.candidates.length}
            </p>
          </div>
          <div className="max-h-96 space-y-2 overflow-y-auto">
            {result.candidates.length === 0 ? (
              <p className="rounded-md bg-white p-3 text-slate-500">No candidates in this range.</p>
            ) : (
              result.candidates.map((candidate) => (
                <div key={candidate.emailMessageId} className="rounded-md bg-white p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold">{candidate.subject}</p>
                      <p className="text-xs text-slate-500">
                        {candidate.sender}
                        {candidate.receivedAt ? ` - ${new Date(candidate.receivedAt).toLocaleString()}` : ""}
                      </p>
                    </div>
                    <span className="rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold">
                      score {candidate.score}
                    </span>
                  </div>
                  <p className="mt-2 text-xs font-semibold text-teal-700">{candidate.reason}</p>
                  <p className="mt-2 text-xs text-slate-600">
                    Include: {candidate.includeReasons.join("; ") || "none"}
                  </p>
                  <p className="mt-1 text-xs text-red-700">
                    Exclude: {candidate.excludeReasons.join("; ") || "none"}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
