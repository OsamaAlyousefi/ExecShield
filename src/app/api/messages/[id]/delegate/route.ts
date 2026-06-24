import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { jsonError } from "@/lib/api/errors";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const email = await prisma.emailMessage.findUnique({ where: { id } });
  if (!email) return jsonError("Email not found.", 404);

  const body = (await request.json().catch(() => ({}))) as { delegatedTo?: string };
  await prisma.messageState.upsert({
    where: { emailMessageId: id },
    update: { status: "delegated", delegatedTo: body.delegatedTo ?? null },
    create: {
      emailMessageId: id,
      status: "delegated",
      delegatedTo: body.delegatedTo ?? null
    }
  });

  return NextResponse.json({ ok: true });
}
