import { randomUUID } from "node:crypto";
import { now } from "../../lib/clock";
import { prisma } from "../../lib/prisma";
import { syncOutlookMeeting } from "../outlook/sync";

const FOLLOW_UP_MS = 30 * 60 * 1000;

/**
 * Keeps one Senoria meeting aligned with the lead's next-step date, then pushes that meeting.
 */
export async function reconcileLeadDate(input: {
  leadId: string;
  ownerId: string | null;
  actorId: string;
  person: string;
  previousStep: string | null;
  previousAt: Date | null;
  nextStep: string | null;
  nextAt: Date | null;
}): Promise<void> {
  const linked = input.previousAt
    ? await prisma.salesMeeting.findFirst({
        where: { leadId: input.leadId, deletedAt: null, startAt: input.previousAt },
        orderBy: { createdAt: "desc" },
      })
    : null;
  if (!input.nextAt) {
    if (!linked) {
      return;
    }
    await prisma.salesMeeting.update({
      where: { id: linked.id },
      data: { deletedAt: now() },
    });
    await syncOutlookMeeting(linked.id, "delete");
    return;
  }
  const title = meetingTitle(input.nextStep);
  if (!linked) {
    const id = randomUUID();
    const ownerId = input.ownerId ?? input.actorId;
    await prisma.salesMeeting.create({
      data: {
        id,
        leadId: input.leadId,
        ownerId,
        title,
        person: input.person,
        kind: "Call",
        startAt: input.nextAt,
        endAt: new Date(input.nextAt.getTime() + FOLLOW_UP_MS),
      },
    });
    await syncOutlookMeeting(id, "create");
    return;
  }
  const duration = Math.max(linked.endAt.getTime() - linked.startAt.getTime(), 60_000);
  await prisma.salesMeeting.update({
    where: { id: linked.id },
    data: {
      title,
      startAt: input.nextAt,
      endAt: new Date(input.nextAt.getTime() + duration),
      ownerId: input.ownerId ?? linked.ownerId,
    },
  });
  await syncOutlookMeeting(linked.id, "update");
}

/** Upcoming meetings follow the lead's new owner, including the calendar event. */
export async function moveLeadMeetings(leadId: string, ownerId: string): Promise<void> {
  const meetings = await prisma.salesMeeting.findMany({
    where: { leadId, deletedAt: null, ownerId: { not: ownerId } },
  });
  for (const meeting of meetings) {
    await prisma.salesMeeting.update({
      where: { id: meeting.id },
      data: { ownerId },
    });
    await syncOutlookMeeting(meeting.id, "update");
  }
}

function meetingTitle(nextStep: string | null): string {
  const trimmed = nextStep?.trim() ?? "";
  return (trimmed || "Follow-up").slice(0, 200);
}
