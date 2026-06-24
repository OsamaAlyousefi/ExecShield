import type { gmail_v1 } from "googleapis";

export type ParsedEmail = {
  gmailMessageId: string;
  gmailThreadId: string;
  rfcMessageId: string | null;
  referencesHeader: string | null;
  senderName: string | null;
  senderEmail: string | null;
  subject: string | null;
  snippet: string | null;
  bodyText: string | null;
  receivedAt: Date;
  isUnread: boolean;
  hasAttachments: boolean;
  links: string[];
};

function getHeader(headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string) {
  return (
    headers?.find((header) => header.name?.toLowerCase() === name.toLowerCase())
      ?.value ?? null
  );
}

function decodeBody(data?: string | null) {
  if (!data) return "";
  try {
    return Buffer.from(data, "base64url").toString("utf8");
  } catch {
    const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
    return Buffer.from(normalized, "base64").toString("utf8");
  }
}

function stripHtml(html: string) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function walkParts(part: gmail_v1.Schema$MessagePart | undefined): gmail_v1.Schema$MessagePart[] {
  if (!part) return [];
  return [part, ...(part.parts ?? []).flatMap(walkParts)];
}

function extractBody(payload?: gmail_v1.Schema$MessagePart) {
  try {
    const parts = walkParts(payload);
    const plain = parts.find((part) => part.mimeType === "text/plain" && part.body?.data);
    if (plain) return decodeBody(plain.body?.data).trim();

    const html = parts.find((part) => part.mimeType === "text/html" && part.body?.data);
    if (html) return stripHtml(decodeBody(html.body?.data));
  } catch {
    return "";
  }

  return "";
}

function parseSender(value: string | null) {
  if (!value) return { senderName: null, senderEmail: null };
  const match = value.match(/^(?:"?([^"<]*)"?\s)?<?([^<>\s]+@[^<>\s]+)>?$/);
  if (!match) return { senderName: null, senderEmail: value };
  return {
    senderName: match[1]?.trim() || null,
    senderEmail: match[2]?.trim() || null
  };
}

function hasAttachment(payload?: gmail_v1.Schema$MessagePart) {
  return walkParts(payload).some(
    (part) => Boolean(part.filename) || Boolean(part.body?.attachmentId)
  );
}

function extractLinks(text: string) {
  const matches = text.match(/https?:\/\/[^\s<>"')]+/gi) ?? [];
  return [...new Set(matches)].slice(0, 20);
}

function parseReceivedAt(message: gmail_v1.Schema$Message, headers?: gmail_v1.Schema$MessagePartHeader[]) {
  const dateHeader = getHeader(headers, "Date");
  if (dateHeader) {
    const date = new Date(dateHeader);
    if (!Number.isNaN(date.getTime())) return date;
  }

  if (message.internalDate) {
    const date = new Date(Number(message.internalDate));
    if (!Number.isNaN(date.getTime())) return date;
  }

  return new Date();
}

export function parseGmailMessage(message: gmail_v1.Schema$Message): ParsedEmail | null {
  if (!message.id || !message.threadId) return null;

  const headers = message.payload?.headers;
  const from = getHeader(headers, "From");
  const { senderName, senderEmail } = parseSender(from);
  const bodyText = extractBody(message.payload).slice(0, 5000);
  const receivedAt = parseReceivedAt(message, headers);

  return {
    gmailMessageId: message.id,
    gmailThreadId: message.threadId,
    rfcMessageId: getHeader(headers, "Message-ID"),
    referencesHeader: getHeader(headers, "References"),
    senderName,
    senderEmail,
    subject: getHeader(headers, "Subject"),
    snippet: message.snippet ?? null,
    bodyText: bodyText || null,
    receivedAt,
    isUnread: Boolean(message.labelIds?.includes("UNREAD")),
    hasAttachments: hasAttachment(message.payload),
    links: extractLinks(`${message.snippet ?? ""}\n${bodyText}`)
  };
}

export function toBase64Url(value: string) {
  return Buffer.from(value)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function buildReplyRaw(input: {
  to: string;
  subject: string;
  body: string;
  rfcMessageId?: string | null;
  referencesHeader?: string | null;
}) {
  const subject = /^re:/i.test(input.subject) ? input.subject : `Re: ${input.subject}`;
  const references = [input.referencesHeader, input.rfcMessageId]
    .filter(Boolean)
    .join(" ")
    .trim();
  const headers = [
    `To: ${input.to}`,
    `Subject: ${subject}`,
    "Content-Type: text/plain; charset=\"UTF-8\"",
    "MIME-Version: 1.0",
    input.rfcMessageId ? `In-Reply-To: ${input.rfcMessageId}` : null,
    references ? `References: ${references}` : null
  ].filter(Boolean);

  return toBase64Url(`${headers.join("\r\n")}\r\n\r\n${input.body}`);
}

export function buildNewEmailRaw(input: {
  to: string;
  subject: string;
  body: string;
}) {
  const headers = [
    `To: ${input.to}`,
    `Subject: ${input.subject}`,
    "Content-Type: text/plain; charset=\"UTF-8\"",
    "MIME-Version: 1.0"
  ];

  return toBase64Url(`${headers.join("\r\n")}\r\n\r\n${input.body}`);
}
