import { NextRequest, NextResponse } from "next/server";
import { jsonError, getErrorMessage } from "@/lib/api/errors";
import { getAIProvider } from "@/lib/ai/provider";
import { prisma } from "@/lib/db/prisma";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { emailMessageId?: string };
    if (!body.emailMessageId) return jsonError("emailMessageId is required.");

    const email = await prisma.emailMessage.findUnique({
      where: { id: body.emailMessageId },
      include: { triage: true }
    });
    if (!email) return jsonError("Email not found.", 404);

    const provider = getAIProvider();
    const replies = await provider.draftReplies({
      sender: email.senderEmail,
      subject: email.subject,
      bodyText: email.bodyText,
      summary: email.triage?.summary,
      action: email.triage?.action,
      riskLevel: email.triage?.riskLevel,
      riskReason: email.triage?.riskReason
    });

    await prisma.replyDraft.deleteMany({
      where: { emailMessageId: email.id, status: "generated" }
    });

    const saved = await Promise.all(
      replies.map((reply) =>
        prisma.replyDraft.create({
          data: {
            emailMessageId: email.id,
            label: reply.label,
            body: reply.body
          }
        })
      )
    );

    return NextResponse.json({ ok: true, replies: saved });
  } catch (error) {
    return jsonError(getErrorMessage(error, "Reply generation failed."), 500);
  }
}
