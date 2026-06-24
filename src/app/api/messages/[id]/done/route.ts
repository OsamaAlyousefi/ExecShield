import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { jsonError } from "@/lib/api/errors";

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const email = await prisma.emailMessage.findUnique({ where: { id } });
  if (!email) return jsonError("Email not found.", 404);

  await prisma.messageState.upsert({
    where: { emailMessageId: id },
    update: { status: "done", delegatedTo: null },
    create: { emailMessageId: id, status: "done" }
  });

  return NextResponse.json({ ok: true });
}
