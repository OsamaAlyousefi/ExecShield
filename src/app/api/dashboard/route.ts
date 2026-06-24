import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { isGmailConnected } from "@/lib/gmail/auth";
import { getSetupStatus } from "@/lib/setup/status";

type DashboardMessage = Prisma.EmailMessageGetPayload<{
  include: {
    triage: true;
    state: true;
    replyDrafts: true;
  };
}>;

function parseJsonArray(value: string | null) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(value: string | null) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function GET() {
  const setup = await getSetupStatus();
  let connected = setup.gmail.connected;
  let messages: DashboardMessage[] = [];

  try {
    [connected, messages] = await Promise.all([
      isGmailConnected(),
      prisma.emailMessage.findMany({
        orderBy: { receivedAt: "desc" },
        include: {
          triage: true,
          state: true,
          replyDrafts: { orderBy: { createdAt: "desc" } }
        }
      })
    ]);
  } catch {
    connected = false;
    messages = [];
  }

  const serialized = messages
    .map((message) => ({
      ...message,
      receivedAt: message.receivedAt.toISOString(),
      createdAt: message.createdAt.toISOString(),
      updatedAt: message.updatedAt.toISOString(),
      links: parseJsonArray(message.linksJson).map(String),
      triage: message.triage
        ? {
            ...message.triage,
            createdAt: message.triage.createdAt.toISOString(),
            updatedAt: message.triage.updatedAt.toISOString(),
            riskSignals: parseJsonArray(message.triage.riskSignalsJson).map(String),
            secondaryLabels: parseJsonArray(message.triage.secondaryLabelsJson).map(String),
            tasks: parseJsonArray(message.triage.tasksJson).map(String),
            followUp:
              parseJsonObject(message.triage.followUpJson) ??
              { needed: false, suggestedDateText: null, reason: null }
          }
        : null,
      state: message.state
        ? {
            ...message.state,
            createdAt: message.state.createdAt.toISOString(),
            updatedAt: message.state.updatedAt.toISOString()
          }
        : null,
      replyDrafts: message.replyDrafts.map((draft) => ({
        ...draft,
        createdAt: draft.createdAt.toISOString(),
        updatedAt: draft.updatedAt.toISOString()
      }))
    }))
    .sort((a, b) => {
      const aClosed = ["done", "sent"].includes(a.state?.status ?? "open") ? 1 : 0;
      const bClosed = ["done", "sent"].includes(b.state?.status ?? "open") ? 1 : 0;
      if (aClosed !== bClosed) return aClosed - bClosed;
      return new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime();
    });

  return NextResponse.json({ ok: true, connected, setup, messages: serialized });
}
