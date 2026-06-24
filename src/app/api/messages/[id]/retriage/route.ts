import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { jsonError, getErrorMessage } from "@/lib/api/errors";
import { runTriage } from "@/lib/triage/run";

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const email = await prisma.emailMessage.findUnique({ where: { id } });
    if (!email) return jsonError("Email not found.", 404);

    await prisma.emailTriage.deleteMany({ where: { emailMessageId: id } });
    const result = await runTriage({ emailMessageId: id, force: true });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return jsonError(getErrorMessage(error, "AI triage failed. Retry."), 500);
  }
}
