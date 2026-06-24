import crypto from "crypto";

const VERSION = "v1";

function getEncryptionKey(): Buffer {
  const value = process.env.TOKEN_ENCRYPTION_KEY;
  if (!value) {
    throw new Error("TOKEN_ENCRYPTION_KEY is required to store Gmail refresh tokens.");
  }

  const candidates = [
    /^[a-f0-9]{64}$/i.test(value) ? Buffer.from(value, "hex") : null,
    Buffer.from(value, "base64"),
    Buffer.from(value, "utf8")
  ].filter(Boolean) as Buffer[];

  const key = candidates.find((candidate) => candidate.length === 32);
  if (!key) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY must decode to 32 bytes for AES-256-GCM."
    );
  }

  return key;
}

export function encryptSecret(plaintext: string): string {
  if (!plaintext) {
    throw new Error("Cannot encrypt an empty secret.");
  }

  // Security: refresh tokens are encrypted before reaching the database.
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final()
  ]);
  const tag = cipher.getAuthTag();

  return [
    VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    encrypted.toString("base64url")
  ].join(":");
}

export function decryptSecret(payload: string): string {
  const [version, ivText, tagText, encryptedText] = payload.split(":");
  if (version !== VERSION || !ivText || !tagText || !encryptedText) {
    throw new Error("Encrypted token format is invalid.");
  }

  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(ivText, "base64url")
  );
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));

  return Buffer.concat([
    decipher.update(Buffer.from(encryptedText, "base64url")),
    decipher.final()
  ]).toString("utf8");
}
