import { randomUUID } from "crypto";
import { google } from "googleapis";
import { getGoogleAuthClient } from "@/lib/gmail/auth";
import { getAssistantTimezone } from "@/lib/assistant/search-tools";

// ---------------------------------------------------------------------------
// Google Calendar integration (Phase 2). Read + create + update events on the
// user's primary calendar. Requires the `calendar.events` OAuth scope, granted
// via a one-time Disconnect -> reconnect Gmail.
// ---------------------------------------------------------------------------

export type CalendarEventSummary = {
  id: string;
  summary: string;
  description: string | null;
  start: string | null; // ISO (or date for all-day)
  end: string | null;
  startText: string; // human-readable, in the user's timezone
  attendees: string[];
  location: string | null;
  hangoutLink: string | null;
  htmlLink: string | null;
  allDay: boolean;
};

export function isMissingCalendarPermission(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /insufficient|permission|scope|forbidden|unauthorized|invalid_grant|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficientPermissions/i.test(
    message
  );
}

export function getCalendarErrorMessage(error: unknown) {
  if (isMissingCalendarPermission(error)) {
    return "Calendar access is missing. Disconnect and reconnect Gmail to grant calendar permission.";
  }
  if (error instanceof Error && /not connected/i.test(error.message)) {
    return "Gmail is not connected. Connect Gmail first.";
  }
  return error instanceof Error ? error.message : "Calendar request failed.";
}

async function getCalendarClient() {
  const auth = await getGoogleAuthClient();
  return google.calendar({ version: "v3", auth });
}

function formatStartText(start: string | null, allDay: boolean, timeZone: string) {
  if (!start) return "Unknown time";
  const date = new Date(start);
  if (Number.isNaN(date.getTime())) return start;
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(allDay ? {} : { hour: "numeric", minute: "2-digit", hour12: true })
  }).format(date);
}

export async function getCalendarEvents(input: {
  timeMin: Date;
  timeMax: Date;
  maxResults?: number;
}): Promise<CalendarEventSummary[]> {
  const calendar = await getCalendarClient();
  const timeZone = getAssistantTimezone();
  const response = await calendar.events.list({
    calendarId: "primary",
    timeMin: input.timeMin.toISOString(),
    timeMax: input.timeMax.toISOString(),
    singleEvents: true,
    orderBy: "startTime",
    maxResults: input.maxResults ?? 25,
    timeZone
  });

  const items = response.data.items ?? [];
  return items
    .filter((event) => event.status !== "cancelled")
    .map((event) => {
      const allDay = Boolean(event.start?.date && !event.start?.dateTime);
      const start = event.start?.dateTime ?? event.start?.date ?? null;
      const end = event.end?.dateTime ?? event.end?.date ?? null;
      return {
        id: event.id ?? "",
        summary: event.summary ?? "(No title)",
        description: event.description ?? null,
        start,
        end,
        startText: formatStartText(start, allDay, timeZone),
        attendees: (event.attendees ?? [])
          .map((attendee) => attendee.email ?? "")
          .filter(Boolean),
        location: event.location ?? null,
        hangoutLink: event.hangoutLink ?? null,
        htmlLink: event.htmlLink ?? null,
        allDay
      };
    });
}

function plusOneHourIso(startDateTime: string) {
  const date = new Date(startDateTime);
  if (Number.isNaN(date.getTime())) return startDateTime;
  return new Date(date.getTime() + 60 * 60 * 1000).toISOString();
}

export async function createCalendarEvent(input: {
  summary: string;
  startDateTime: string;
  endDateTime?: string | null;
  attendees?: string[];
  description?: string | null;
  location?: string | null;
}): Promise<CalendarEventSummary> {
  const calendar = await getCalendarClient();
  const timeZone = getAssistantTimezone();
  const response = await calendar.events.insert({
    calendarId: "primary",
    sendUpdates: "all",
    // Required for Google to process the conferenceData.createRequest and mint
    // a Google Meet link for the event.
    conferenceDataVersion: 1,
    requestBody: {
      summary: input.summary,
      description: input.description ?? undefined,
      location: input.location ?? undefined,
      start: { dateTime: input.startDateTime, timeZone },
      end: { dateTime: input.endDateTime || plusOneHourIso(input.startDateTime), timeZone },
      attendees: (input.attendees ?? []).filter(Boolean).map((email) => ({ email })),
      conferenceData: {
        createRequest: {
          requestId: randomUUID(),
          conferenceSolutionKey: { type: "hangoutsMeet" }
        }
      }
    }
  });

  const event = response.data;
  const start = event.start?.dateTime ?? event.start?.date ?? input.startDateTime;
  return {
    id: event.id ?? "",
    summary: event.summary ?? input.summary,
    description: event.description ?? null,
    start,
    end: event.end?.dateTime ?? event.end?.date ?? null,
    startText: formatStartText(start, false, timeZone),
    attendees: (event.attendees ?? []).map((a) => a.email ?? "").filter(Boolean),
    location: event.location ?? null,
    hangoutLink: event.hangoutLink ?? null,
    htmlLink: event.htmlLink ?? null,
    allDay: false
  };
}

export async function deleteCalendarEvent(eventId: string): Promise<void> {
  const calendar = await getCalendarClient();
  await calendar.events.delete({
    calendarId: "primary",
    eventId,
    sendUpdates: "all"
  });
}

export async function updateCalendarEvent(input: {
  eventId: string;
  startDateTime?: string | null;
  endDateTime?: string | null;
  summary?: string | null;
  description?: string | null;
}): Promise<CalendarEventSummary> {
  const calendar = await getCalendarClient();
  const timeZone = getAssistantTimezone();

  const patchStart = input.startDateTime ? { dateTime: input.startDateTime, timeZone } : undefined;
  const patchEnd = input.startDateTime
    ? { dateTime: input.endDateTime || plusOneHourIso(input.startDateTime), timeZone }
    : input.endDateTime
      ? { dateTime: input.endDateTime, timeZone }
      : undefined;

  const response = await calendar.events.patch({
    calendarId: "primary",
    eventId: input.eventId,
    sendUpdates: "all",
    requestBody: {
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.description ? { description: input.description } : {}),
      ...(patchStart ? { start: patchStart } : {}),
      ...(patchEnd ? { end: patchEnd } : {})
    }
  });

  const event = response.data;
  const start = event.start?.dateTime ?? event.start?.date ?? null;
  return {
    id: event.id ?? input.eventId,
    summary: event.summary ?? "(No title)",
    description: event.description ?? null,
    start,
    end: event.end?.dateTime ?? event.end?.date ?? null,
    startText: formatStartText(start, false, timeZone),
    attendees: (event.attendees ?? []).map((a) => a.email ?? "").filter(Boolean),
    location: event.location ?? null,
    hangoutLink: event.hangoutLink ?? null,
    htmlLink: event.htmlLink ?? null,
    allDay: false
  };
}
