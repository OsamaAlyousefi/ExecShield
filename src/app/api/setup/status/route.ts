import { NextResponse } from "next/server";
import { getSetupStatus } from "@/lib/setup/status";

export async function GET() {
  const setup = await getSetupStatus();
  return NextResponse.json({ ok: true, setup });
}
