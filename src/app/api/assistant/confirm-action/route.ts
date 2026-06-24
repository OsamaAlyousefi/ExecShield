import { NextRequest, NextResponse } from "next/server";
import { getErrorMessage, jsonError } from "@/lib/api/errors";
import { createGmailDraft } from "@/lib/assistant/tools";
import {
  createCalendarEvent,
  deleteCalendarEvent,
  getCalendarErrorMessage,
  updateCalendarEvent
} from "@/lib/calendar/calendar";

type ConfirmBody = {
  action?: string;
  data?: {
    // email draft
    to?: string;
    subject?: string;
    body?: string;
    threadId?: string | null;
    emailMessageId?: string | null;
    // calendar event
    summary?: string;
    startDateTime?: string;
    endDateTime?: string | null;
    attendees?: string[];
    description?: string | null;
    eventId?: string | null;
  };
};

export async function POST(request: NextRequest) {
  let body: ConfirmBody;
  try {
    body = (await request.json()) as ConfirmBody;
  } catch {
    return jsonError("Invalid request body.");
  }

  const data = body.data ?? {};

  if (body.action === "create_gmail_draft") {
    if (!data.to?.trim() || !data.subject?.trim() || !data.body?.trim()) {
      return jsonError("Draft preview is missing to, subject, or body.");
    }
    try {
      const gmailDraftId = await createGmailDraft({
        to: data.to.trim(),
        subject: data.subject.trim(),
        body: data.body.trim(),
        threadId: data.threadId ?? null,
        emailMessageId: data.emailMessageId ?? null
      });
      return NextResponse.json({
        ok: true,
        gmailDraftId,
        gmailUrl: "https://mail.google.com/mail/u/0/#drafts",
        message: "Gmail draft created."
      });
    } catch (error) {
      return jsonError(getErrorMessage(error, "Assistant action failed."), 500);
    }
  }

  if (body.action === "create_calendar_event") {
    if (!data.summary?.trim() || !data.startDateTime?.trim()) {
      return jsonError("Event is missing a title or start time.");
    }
    try {
      const event = await createCalendarEvent({
        summary: data.summary.trim(),
        startDateTime: data.startDateTime,
        endDateTime: data.endDateTime ?? null,
        attendees: data.attendees ?? [],
        description: data.description ?? null
      });
      return NextResponse.json({
        ok: true,
        event,
        message: `Added "${event.summary}" to your calendar for ${event.startText}.${
          event.hangoutLink ? ` Google Meet link: ${event.hangoutLink}` : ""
        }`
      });
    } catch (error) {
      return jsonError(getCalendarErrorMessage(error), 500);
    }
  }

  if (body.action === "reschedule_calendar_event") {
    if (!data.eventId?.trim() || !data.startDateTime?.trim()) {
      return jsonError("Reschedule is missing the event id or new start time.");
    }
    try {
      const event = await updateCalendarEvent({
        eventId: data.eventId.trim(),
        startDateTime: data.startDateTime,
        endDateTime: data.endDateTime ?? null,
        summary: data.summary ?? null
      });
      return NextResponse.json({
        ok: true,
        event,
        message: `Moved "${event.summary}" to ${event.startText}.`
      });
    } catch (error) {
      return jsonError(getCalendarErrorMessage(error), 500);
    }
  }

  if (body.action === "delete_calendar_event") {
    if (!data.eventId?.trim()) {
      return jsonError("Delete is missing the event id.");
    }
    try {
      await deleteCalendarEvent(data.eventId.trim());
      return NextResponse.json({
        ok: true,
        message: `Deleted "${data.summary?.trim() || "event"}" from your calendar.`
      });
    } catch (error) {
      return jsonError(getCalendarErrorMessage(error), 500);
    }
  }

  return jsonError("Unsupported assistant action.");
}
