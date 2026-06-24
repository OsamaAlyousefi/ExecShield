import { NextRequest, NextResponse } from "next/server";
import { getAIProvider } from "@/lib/ai/provider";
import { jsonError, getErrorMessage } from "@/lib/api/errors";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      instruction?: string;
      to?: string;
      subject?: string;
    };

    if (!body.instruction?.trim()) {
      return jsonError("Instruction is required.");
    }

    const provider = getAIProvider();
    const generated = await provider.composeEmail({
      instruction: body.instruction.trim(),
      to: body.to?.trim() || null,
      subject: body.subject?.trim() || null
    });

    return NextResponse.json({
      ok: true,
      to: generated.to ?? body.to?.trim() ?? "",
      subject: generated.subject,
      body: generated.body
    });
  } catch (error) {
    return jsonError(getErrorMessage(error, "Email generation failed."), 500);
  }
}
