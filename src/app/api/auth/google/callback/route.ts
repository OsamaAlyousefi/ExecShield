import { NextRequest, NextResponse } from "next/server";
import { getOAuthClient, storeGoogleRefreshToken } from "@/lib/gmail/auth";

export async function GET(request: NextRequest) {
  const baseUrl = new URL("/", request.url);
  const code = request.nextUrl.searchParams.get("code");
  const oauthError = request.nextUrl.searchParams.get("error");

  if (oauthError) {
    baseUrl.searchParams.set("error", `Google OAuth failed: ${oauthError}`);
    return NextResponse.redirect(baseUrl);
  }

  if (!code) {
    baseUrl.searchParams.set("error", "Google OAuth callback did not include a code.");
    return NextResponse.redirect(baseUrl);
  }

  try {
    const client = getOAuthClient();
    const { tokens } = await client.getToken(code);
    if (!tokens.refresh_token) {
      throw new Error("Google did not return a refresh token. Reconnect and approve access.");
    }

    await storeGoogleRefreshToken(tokens.refresh_token);
    baseUrl.searchParams.set("connected", "1");
    return NextResponse.redirect(baseUrl);
  } catch (error) {
    baseUrl.searchParams.set(
      "error",
      error instanceof Error ? error.message : "Google OAuth callback failed."
    );
    return NextResponse.redirect(baseUrl);
  }
}
