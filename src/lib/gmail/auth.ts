import { google } from "googleapis";
import { prisma } from "@/lib/db/prisma";
import { decryptSecret, encryptSecret } from "@/lib/security/encryption";
import { getGoogleEnvStatus, getMissingEnvMessage } from "@/lib/setup/status";

export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.send",
  // Phase 2: read + create/update calendar events. Requires a one-time
  // Disconnect -> reconnect Gmail to grant the new scope.
  "https://www.googleapis.com/auth/calendar.events"
];

export function getOAuthClient() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri = process.env.GOOGLE_REDIRECT_URI;
  const { missingGoogle } = getGoogleEnvStatus();

  if (missingGoogle.length > 0) {
    throw new Error(getMissingEnvMessage(missingGoogle));
  }

  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}

export async function storeGoogleRefreshToken(refreshToken: string) {
  const encryptedRefreshToken = encryptSecret(refreshToken);

  await prisma.connectedAccount.upsert({
    where: { provider: "google" },
    update: { encryptedRefreshToken },
    create: { provider: "google", encryptedRefreshToken }
  });
}

export async function getGoogleAuthClient() {
  const account = await prisma.connectedAccount.findUnique({
    where: { provider: "google" }
  });

  if (!account) {
    throw new Error("Gmail is not connected.");
  }

  const client = getOAuthClient();
  client.setCredentials({
    refresh_token: decryptSecret(account.encryptedRefreshToken)
  });

  return client;
}

export async function isGmailConnected() {
  const account = await prisma.connectedAccount.findUnique({
    where: { provider: "google" },
    select: { id: true }
  });
  return Boolean(account);
}
