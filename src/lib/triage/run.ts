import { prisma } from "@/lib/db/prisma";
import { getAIProvider } from "@/lib/ai/provider";
import type { TriageEmailInput, TriageEmailResult } from "@/lib/ai/types";

function parseLinks(linksJson: string | null) {
  if (!linksJson) return [];
  try {
    const parsed = JSON.parse(linksJson);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function toTriageInput(email: {
  gmailMessageId: string;
  senderName: string | null;
  senderEmail: string | null;
  subject: string | null;
  snippet: string | null;
  bodyText: string | null;
  receivedAt: Date;
  hasAttachments: boolean;
  linksJson: string | null;
}): TriageEmailInput {
  const sender = [email.senderName, email.senderEmail].filter(Boolean).join(" <");
  return {
    id: email.gmailMessageId,
    sender: sender || email.senderEmail,
    subject: email.subject,
    snippet: email.snippet,
    // Security: attachment contents are never sent to AI, only the presence flag.
    bodyText: email.bodyText?.slice(0, 5000) ?? null,
    receivedAt: email.receivedAt.toISOString(),
    hasAttachments: email.hasAttachments,
    links: parseLinks(email.linksJson)
  };
}

async function saveFailedTriage(emailMessageId: string, message: string) {
  await prisma.emailTriage.upsert({
    where: { emailMessageId },
    update: {
      status: "failed",
      errorMessage: message,
      priority: 1,
      bucket: "can_wait",
      summary: "AI failed — retry later",
      action: "Retry later",
      primaryLabel: "Low priority",
      secondaryLabelsJson: "[]",
      priorityReason: "AI triage failed",
      riskLevel: "low",
      riskReason: "No risk assessment available",
      riskSignalsJson: "[]",
      tasksJson: "[]",
      followUpJson: JSON.stringify({ needed: false, suggestedDateText: null, reason: null }),
      rawJson: null
    },
    create: {
      emailMessageId,
      status: "failed",
      errorMessage: message,
      priority: 1,
      bucket: "can_wait",
      summary: "AI failed — retry later",
      action: "Retry later",
      primaryLabel: "Low priority",
      secondaryLabelsJson: "[]",
      priorityReason: "AI triage failed",
      riskLevel: "low",
      riskReason: "No risk assessment available",
      riskSignalsJson: "[]",
      tasksJson: "[]",
      followUpJson: JSON.stringify({ needed: false, suggestedDateText: null, reason: null })
    }
  });
}

async function saveTriage(emailMessageId: string, result: TriageEmailResult) {
  await prisma.emailTriage.upsert({
    where: { emailMessageId },
    update: {
      priority: result.priority,
      bucket: result.bucket,
      summary: result.summary,
      action: result.action,
      delegateTo: result.delegateTo,
      primaryLabel: result.primaryLabel,
      secondaryLabelsJson: JSON.stringify(result.secondaryLabels),
      priorityReason: result.priorityReason,
      riskLevel: result.riskLevel,
      riskReason: result.riskReason,
      riskSignalsJson: JSON.stringify(result.riskSignals),
      tasksJson: JSON.stringify(result.tasks),
      followUpJson: JSON.stringify(result.followUp),
      rawJson: JSON.stringify(result),
      status: "complete",
      errorMessage: null
    },
    create: {
      emailMessageId,
      priority: result.priority,
      bucket: result.bucket,
      summary: result.summary,
      action: result.action,
      delegateTo: result.delegateTo,
      primaryLabel: result.primaryLabel,
      secondaryLabelsJson: JSON.stringify(result.secondaryLabels),
      priorityReason: result.priorityReason,
      riskLevel: result.riskLevel,
      riskReason: result.riskReason,
      riskSignalsJson: JSON.stringify(result.riskSignals),
      tasksJson: JSON.stringify(result.tasks),
      followUpJson: JSON.stringify(result.followUp),
      rawJson: JSON.stringify(result),
      status: "complete"
    }
  });
}

export async function runTriage(options: { emailMessageId?: string; force?: boolean } = {}) {
  const emails = await prisma.emailMessage.findMany({
    where: options.emailMessageId
      ? { id: options.emailMessageId }
      : {
          OR: [
            { triage: null },
            { triage: { status: "failed" } }
          ]
        },
    include: { triage: true },
    orderBy: { receivedAt: "desc" },
    take: options.emailMessageId ? 1 : 50
  });

  const targets = emails.filter(
    (email) => options.force || !email.triage || email.triage.status === "failed"
  );

  const provider = getAIProvider();
  let completed = 0;
  let failed = 0;
  let errorMessage: string | null = null;

  for (let index = 0; index < targets.length; index += 5) {
    const batch = targets.slice(index, index + 5);
    try {
      const results = await provider.triageEmails(batch.map(toTriageInput));
      const byGmailId = new Map(results.map((result) => [result.id, result]));

      for (const email of batch) {
        const result = byGmailId.get(email.gmailMessageId);
        if (!result) {
          failed += 1;
          await saveFailedTriage(email.id, "AI response did not include this email.");
          continue;
        }
        await saveTriage(email.id, result);
        completed += 1;
      }
    } catch (error) {
      failed += batch.length;
      const message = error instanceof Error ? error.message : "AI triage failed.";
      errorMessage = message;
      for (const email of batch) {
        await saveFailedTriage(email.id, message);
      }
    }
  }

  return { completed, failed, skipped: emails.length - targets.length, errorMessage };
}
