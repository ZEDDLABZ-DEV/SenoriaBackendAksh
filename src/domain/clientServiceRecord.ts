import { formatClock } from "../lib/dates";

const TYPE_LABELS: Record<string, string> = {
  personal_care: "Personal Care",
  wellness_check: "Wellness Check",
  companionship: "Companionship",
  medication_support: "Medication Support",
  doctor_visit: "Doctor Visit",
  other: "Other",
  regular_visit: "Regular Visit",
};

export function isCompletedVisitRecord(visit: { completed: boolean; dailyVisitStatus: string }): boolean {
  const status = visit.dailyVisitStatus.trim().toLowerCase();
  if (status === "cancelled" || status === "canceled") {
    return false;
  }
  return visit.completed || status === "completed";
}

export function isClientServiceRecordAvailable(
  appointmentStatus: string,
  visits: Array<{ completed: boolean; dailyVisitStatus: string }>,
): boolean {
  return appointmentStatus === "completed" && visits.some((visit) => isCompletedVisitRecord(visit));
}

export function appointmentTypeLabel(value: string): string {
  const key = value.trim();
  if (!key) {
    return "";
  }
  return (
    TYPE_LABELS[key] ??
    key.replace(/_/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase())
  );
}

export function serviceTypeLabel(serviceNames: string[], appointmentType: string): string {
  const names = serviceNames.map((name) => name.trim()).filter((name) => name.length > 0);
  if (names.length > 0) {
    return names.join(", ");
  }
  return appointmentTypeLabel(appointmentType);
}

export function formatClockLabel(hour: number, minute: number): string {
  const suffix = hour >= 12 ? "pm" : "am";
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${String(minute).padStart(2, "0")}${suffix}`;
}

export function clockLabelInTimeZone(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  let hour = Number(read("hour"));
  if (hour === 24) {
    hour = 0;
  }
  return formatClockLabel(hour, Number(read("minute")));
}

export function clockLabelFromSchedule(value: string | null | undefined): string {
  if (!value?.trim()) {
    return "";
  }
  const clock = formatClock(value.trim());
  const match = /^(\d{2}):(\d{2})$/.exec(clock);
  if (!match) {
    return value.trim();
  }
  return formatClockLabel(Number(match[1]), Number(match[2]));
}

export function recordFilename(lastName: string, serviceDate: string): string {
  const ascii = lastName.normalize("NFKD").replace(/\p{M}/gu, "");
  const slug = ascii
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9-]+/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `client-service-record-${slug || "client"}-${serviceDate}.pdf`;
}
