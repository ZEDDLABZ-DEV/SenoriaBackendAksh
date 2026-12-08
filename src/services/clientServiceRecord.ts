import {
  clockLabelFromSchedule,
  clockLabelInTimeZone,
  recordFilename,
  serviceTypeLabel,
} from "../domain/clientServiceRecord";
import { assertUuid } from "../domain/ids";
import { nullableDate } from "../lib/dates";
import { conflict, notFound } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { calendarDateInTimeZone } from "../lib/timezone";
import { listedServices } from "../serializers/appointment";
import { renderClientServiceRecord, type ClientServiceRecordForm } from "./clientServiceRecordPdf";
import { buildVisitReport, type ReportDay } from "./visitReport.service";

export const CLIENT_SERVICE_RECORD_UNAVAILABLE =
  "The client service record is not available until the appointment is completed and its visit report exists.";

function personName(person: { firstName: string; lastName: string }): string {
  return `${person.firstName} ${person.lastName}`.replace(/\s+/g, " ").trim();
}

function assignedTaskLabel(item: { name: string; detail: string }): string {
  const name = item.name.replace(/\s+/g, " ").trim();
  const detail = item.detail.replace(/\s+/g, " ").trim();
  if (name && detail) {
    return `${name} (${detail})`;
  }
  return name || detail;
}

function formFor(row: ReportDay, serviceType: string, timeZone: string): ClientServiceRecordForm {
  const name = personName(row.client);
  const caregiver = personName(row.caregiver);
  return {
    clientName: name,
    caregiverName: caregiver,
    serviceDate: row.serviceDate,
    startTime: row.checkInAt
      ? clockLabelInTimeZone(new Date(row.checkInAt), timeZone)
      : clockLabelFromSchedule(row.scheduledStartTime),
    endTime: row.completedAt
      ? clockLabelInTimeZone(new Date(row.completedAt), timeZone)
      : clockLabelFromSchedule(row.scheduledEndTime),
    serviceType,
    tasks: row.items.flatMap((item) => {
      const label = assignedTaskLabel(item);
      return label ? [{ label, completed: item.completed }] : [];
    }),
    signatureName: caregiver,
    signatureDate: row.completedAt
      ? calendarDateInTimeZone(new Date(row.completedAt), timeZone)
      : row.serviceDate,
  };
}

export async function clientServiceRecordPdf(appointmentId: string, timeZone: string, today: string) {
  assertUuid(appointmentId);
  const appointment = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: { services: { include: { service: true } } },
  });
  if (!appointment) {
    throw notFound();
  }
  const start = nullableDate(appointment.scheduledDate);
  const end = nullableDate(appointment.endDate) ?? start;
  if (appointment.appointmentStatus !== "completed" || !start || !end) {
    throw conflict(CLIENT_SERVICE_RECORD_UNAVAILABLE);
  }

  const report = await buildVisitReport(
    {
      period: "custom",
      from: start,
      to: end,
      caregiverId: appointment.caregiverId,
      clientId: appointment.clientId,
      status: "all",
    },
    timeZone,
    today,
  );
  const row = report.rows
    .filter((entry) => entry.appointmentId === appointment.id && entry.clientServiceRecordAvailable)
    .sort((left, right) => left.serviceDate.localeCompare(right.serviceDate))
    .at(-1);
  if (!row) {
    throw conflict(CLIENT_SERVICE_RECORD_UNAVAILABLE);
  }

  const serviceType = serviceTypeLabel(
    listedServices(appointment.services).map((service) => service.name),
    appointment.appointmentType,
  );
  const buffer = await renderClientServiceRecord(formFor(row, serviceType, timeZone));
  return {
    filename: recordFilename(row.client.lastName, row.serviceDate),
    buffer,
  };
}
