import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";

export async function POST() {
  await prisma.emailMessage.deleteMany();
  return NextResponse.json({ ok: true });
}
