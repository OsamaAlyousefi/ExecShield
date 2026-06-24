import { NextResponse } from "next/server";
import { getOAuthClient, GMAIL_SCOPES } from "@/lib/gmail/auth";
import { getErrorMessage } from "@/lib/api/errors";
import { getGoogleEnvStatus, getMissingEnvMessage } from "@/lib/setup/status";

export async function GET(request: Request) {
  try {
    const { missingGoogle } = getGoogleEnvStatus();
    if (missingGoogle.length > 0) {
      const url = new URL("/", request.url);
      url.searchParams.set("setup", "required");
      url.searchParams.set("error", getMissingEnvMessage(missingGoogle));
      return NextResponse.redirect(url);
    }

    const client = getOAuthClient();
    const url = client.generateAuthUrl({
      access_type: "offline",
      prompt: "consent",
      scope: GMAIL_SCOPES,
      include_granted_scopes: true
    });

    return NextResponse.redirect(url);
  } catch (error) {
    const url = new URL("/", request.url);
    url.searchParams.set("error", getErrorMessage(error));
    return NextResponse.redirect(url);
  }
}
