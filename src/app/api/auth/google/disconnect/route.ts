import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { getErrorMessage, jsonError } from "@/lib/api/errors";

export async function POST() {
  try {
    await prisma.connectedAccount.deleteMany({
      where: { provider: "google" }
    });

    return NextResponse.json({
      ok: true,
      message: "Gmail disconnected. Local access tokens were removed; synced emails remain cached."
    });
  } catch (error) {
    return jsonError(getErrorMessage(error, "Could not disconnect Gmail."), 500);
  }
}
