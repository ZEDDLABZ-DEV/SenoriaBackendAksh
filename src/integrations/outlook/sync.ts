import { now } from "../../lib/clock";
import { prisma } from "../../lib/prisma";
import {
  isMicrosoftCalendarEnabled,
  microsoftAccessToken,
  MicrosoftCalendarNotConnected,
} from "../microsoft/oauth";
import { externalSyncData } from "../externalSync";
import { logIntegration } from "../log";
import { isIntegrationEnabled } from "../status";
import {
  createCalendarEvent,
  createUserCalendarEvent,
  deleteCalendarEvent,
  deleteUserCalendarEvent,
  graphUtc,
  updateCalendarEvent,
  updateUserCalendarEvent,
  type OutlookEventBody,
} from "./client";

export type OutlookSyncAction = "create" | "update" | "delete";

export type OutlookEnsureResult =
  | { synced: false; reason: "outlook_not_configured" }
  | { synced: false; reason: "microsoft_calendar_not_connected" }
  | { synced: false; reason: "outlook_sync_failed" }
  | { synced: true; eventId: string };

type MeetingSyncRow = {
  id: string;
  ownerId: string;
  title: string;
  person: string;
  kind: string;
  startAt: Date;
  endAt: Date;
  deletedAt: Date | null;
  externalSource: string | null;
  externalId: string | null;
  calendarUserId: string | null;
};

const chains = new Map<string, Promise<unknown>>();

function exclusive<T>(meetingId: string, work: () => Promise<T>): Promise<T> {
  const previous = chains.get(meetingId) ?? Promise.resolve();
  const run = previous.then(work, work);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  chains.set(meetingId, settled);
  void settled.finally(() => {
    if (chains.get(meetingId) === settled) {
      chains.delete(meetingId);
    }
  });
  return run;
}

/**
 * Pushes a meeting after it is saved.
 * A connected owner is written to that person's calendar. Otherwise the shared mailbox is used when Outlook is enabled.
 * Errors are stored on the meeting and are not rethrown.
 */
export function syncOutlookMeeting(meetingId: string, action: OutlookSyncAction): Promise<void> {
  return exclusive(meetingId, async () => {
    try {
      await apply(meetingId, action);
    } catch (error) {
      logIntegration("failed", { integration: "outlook", meetingId, externalId: await storedEventId(meetingId) });
      await recordFailure(meetingId, error);
    }
  });
}

/**
 * Creates the calendar event, or updates it when the meeting already has an external id.
 * Does not call Graph when neither the owner's calendar nor the shared mailbox is available.
 */
export function ensureOutlookMeeting(meetingId: string): Promise<OutlookEnsureResult> {
  return exclusive(meetingId, async () => {
    const meeting = await prisma.salesMeeting.findUnique({ where: { id: meetingId } });
    if (!meeting) {
      return { synced: false, reason: "outlook_not_configured" };
    }
    const personal = await prefersPersonal(meeting);
    if (!personal && !isIntegrationEnabled("outlook")) {
      if (isMicrosoftCalendarEnabled()) {
        return { synced: false, reason: "microsoft_calendar_not_connected" };
      }
      return { synced: false, reason: "outlook_not_configured" };
    }
    try {
      const eventId = personal ? await savePersonal(meeting) : await saveEvent(meetingId);
      if (!eventId) {
        return { synced: false, reason: "microsoft_calendar_not_connected" };
      }
      return { synced: true, eventId };
    } catch (error) {
      logIntegration("failed", { integration: "outlook", meetingId, externalId: await storedEventId(meetingId) });
      await recordFailure(meetingId, error);
      return { synced: false, reason: "outlook_sync_failed" };
    }
  });
}

async function apply(meetingId: string, action: OutlookSyncAction): Promise<void> {
  const meeting = await prisma.salesMeeting.findUnique({ where: { id: meetingId } });
  if (!meeting || (action !== "delete" && meeting.deletedAt)) {
    return;
  }
  if (await prefersPersonal(meeting)) {
    if (action === "delete") {
      await removePersonal(meeting);
      return;
    }
    await savePersonal(meeting);
    return;
  }
  if (!isIntegrationEnabled("outlook")) {
    return;
  }
  if (action === "delete") {
    await removeEvent(meetingId);
    return;
  }
  if (action === "update") {
    if (meeting.externalSource !== "outlook" || !meeting.externalId || meeting.calendarUserId) {
      return;
    }
  }
  await saveEvent(meetingId);
}

async function prefersPersonal(meeting: { ownerId: string; calendarUserId: string | null }): Promise<boolean> {
  if (!isMicrosoftCalendarEnabled()) {
    return false;
  }
  if (meeting.calendarUserId) {
    return true;
  }
  const connection = await prisma.microsoftCalendarConnection.findUnique({
    where: { userId: meeting.ownerId },
    select: { userId: true },
  });
  return Boolean(connection);
}

async function saveEvent(meetingId: string): Promise<string> {
  const meeting = await loadMeeting(meetingId);
  const eventId = await upsertEvent(meeting);
  await prisma.salesMeeting.update({
    where: { id: meeting.id },
    data: { ...externalSyncData("outlook", eventId, now()), calendarUserId: null },
  });
  logIntegration("succeeded", { integration: "outlook", externalId: eventId, meetingId: meeting.id });
  return eventId;
}

async function savePersonal(meeting: MeetingSyncRow): Promise<string | null> {
  const connection = await prisma.microsoftCalendarConnection.findUnique({
    where: { userId: meeting.ownerId },
    select: { userId: true },
  });
  if (!connection) {
    return null;
  }
  let current = meeting;
  if (current.calendarUserId && current.calendarUserId !== current.ownerId && current.externalId) {
    const removed = await deleteOwnedEvent(current.calendarUserId, current.externalId);
    if (removed === "skipped") {
      return null;
    }
    await clearLink(current.id);
    current = { ...current, externalSource: null, externalId: null, calendarUserId: null };
  }
  if (!current.calendarUserId && current.externalSource === "outlook" && current.externalId) {
    if (isIntegrationEnabled("outlook")) {
      await deleteCalendarEvent(current.externalId);
    }
    await clearLink(current.id);
    current = { ...current, externalSource: null, externalId: null, calendarUserId: null };
  }
  const token = await microsoftAccessToken(current.ownerId);
  const eventId = await upsertUserEvent(current, token);
  await prisma.salesMeeting.update({
    where: { id: current.id },
    data: { ...externalSyncData("outlook", eventId, now()), calendarUserId: current.ownerId },
  });
  logIntegration("succeeded", { integration: "outlook", externalId: eventId, meetingId: current.id });
  return eventId;
}

async function removeEvent(meetingId: string): Promise<void> {
  const meeting = await prisma.salesMeeting.findUnique({ where: { id: meetingId } });
  if (!meeting || meeting.externalSource !== "outlook" || !meeting.externalId || meeting.calendarUserId) {
    return;
  }
  await deleteCalendarEvent(meeting.externalId);
  await prisma.salesMeeting.update({
    where: { id: meeting.id },
    data: { lastSyncedAt: now(), syncError: null },
  });
  logIntegration("succeeded", { integration: "outlook", externalId: meeting.externalId, meetingId: meeting.id });
}

async function removePersonal(meeting: MeetingSyncRow): Promise<void> {
  if (meeting.externalSource !== "outlook" || !meeting.externalId || !meeting.calendarUserId) {
    return;
  }
  const removed = await deleteOwnedEvent(meeting.calendarUserId, meeting.externalId);
  if (removed === "skipped") {
    await recordFailure(meeting.id, new MicrosoftCalendarNotConnected());
    return;
  }
  await prisma.salesMeeting.update({
    where: { id: meeting.id },
    data: { lastSyncedAt: now(), syncError: null },
  });
  logIntegration("succeeded", { integration: "outlook", externalId: meeting.externalId, meetingId: meeting.id });
}

async function deleteOwnedEvent(userId: string, eventId: string): Promise<"deleted" | "skipped"> {
  try {
    const token = await microsoftAccessToken(userId);
    await deleteUserCalendarEvent(token, eventId);
    return "deleted";
  } catch (error) {
    if (error instanceof MicrosoftCalendarNotConnected) {
      return "skipped";
    }
    throw error;
  }
}

async function upsertEvent(meeting: MeetingSyncRow): Promise<string> {
  if (meeting.externalSource && meeting.externalSource !== "outlook") {
    throw new Error("Outlook sync skipped because the meeting is linked to another system");
  }
  const fields = eventFields(meeting);
  if (meeting.externalSource === "outlook" && meeting.externalId && !meeting.calendarUserId) {
    const updated = await updateCalendarEvent(meeting.externalId, fields);
    if (updated !== "missing") {
      return updated;
    }
  }
  return createCalendarEvent({ ...fields, transactionId: meeting.id });
}

async function upsertUserEvent(meeting: MeetingSyncRow, accessToken: string): Promise<string> {
  if (meeting.externalSource && meeting.externalSource !== "outlook") {
    throw new Error("Outlook sync skipped because the meeting is linked to another system");
  }
  const fields = eventFields(meeting);
  if (meeting.calendarUserId === meeting.ownerId && meeting.externalSource === "outlook" && meeting.externalId) {
    const updated = await updateUserCalendarEvent(accessToken, meeting.externalId, fields);
    if (updated !== "missing") {
      return updated;
    }
  }
  return createUserCalendarEvent(accessToken, { ...fields, transactionId: meeting.id });
}

async function clearLink(meetingId: string): Promise<void> {
  await prisma.salesMeeting.update({
    where: { id: meetingId },
    data: { externalSource: null, externalId: null, calendarUserId: null, syncError: null },
  });
}

async function loadMeeting(meetingId: string): Promise<MeetingSyncRow> {
  const meeting = await prisma.salesMeeting.findUnique({ where: { id: meetingId } });
  if (!meeting) {
    throw new Error("Outlook meeting was not found");
  }
  return meeting;
}

function eventFields(meeting: MeetingSyncRow): OutlookEventBody {
  const subject = meeting.title.trim().slice(0, 255) || "Meeting";
  return {
    subject,
    body: {
      contentType: "Text",
      content: `${meeting.kind} with ${meeting.person}\nSenoria meeting ${meeting.id}`.slice(0, 8000),
    },
    start: graphUtc(meeting.startAt),
    end: graphUtc(meeting.endAt),
    isReminderOn: false,
  };
}

async function storedEventId(meetingId: string): Promise<string | null> {
  const meeting = await prisma.salesMeeting
    .findUnique({ where: { id: meetingId }, select: { externalId: true } })
    .catch(() => null);
  return meeting?.externalId ?? null;
}

async function recordFailure(meetingId: string, error: unknown): Promise<void> {
  const message = syncErrorMessage(error);
  await prisma.salesMeeting
    .update({ where: { id: meetingId }, data: { syncError: message } })
    .catch(() => undefined);
}

function syncErrorMessage(error: unknown): string {
  if (error instanceof Error && (error.message.startsWith("Outlook ") || error.message.startsWith("Microsoft calendar"))) {
    return error.message.slice(0, 500);
  }
  return "Outlook request failed";
}
