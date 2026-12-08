import { describe, expect, it, vi } from "vitest";
import {
  clockLabelFromSchedule,
  clockLabelInTimeZone,
  formatClockLabel,
  isClientServiceRecordAvailable,
  recordFilename,
  serviceTypeLabel,
} from "../src/domain/clientServiceRecord";
import {
  adminNoteForOther,
  ClosedSetError,
  parseProficiency,
  parseSeverity,
} from "../src/domain/enums";
import { presentVisit } from "../src/domain/visit";
import { errorHandler } from "../src/middleware/errorHandler";
import { logIntegration } from "../src/integrations/log";
import { redact } from "../src/lib/logger";
import { formatDurationHours } from "../src/lib/dates";
import { calendarDateInTimeZone, resolveTimeZone } from "../src/lib/timezone";

describe("client service record", () => {
  it("formats clock times, service type, filename, and availability", () => {
    expect(formatClockLabel(0, 5)).toBe("12:05am");
    expect(formatClockLabel(9, 0)).toBe("9:00am");
    expect(formatClockLabel(12, 0)).toBe("12:00pm");
    expect(formatClockLabel(13, 5)).toBe("1:05pm");
    expect(clockLabelFromSchedule("09:00")).toBe("9:00am");
    expect(clockLabelFromSchedule("")).toBe("");
    expect(clockLabelInTimeZone(new Date("2026-10-19T16:05:00.000Z"), "America/Vancouver")).toBe("9:05am");
    expect(clockLabelInTimeZone(new Date("2026-10-20T06:30:00.000Z"), "America/Vancouver")).toBe("11:30pm");
    expect(serviceTypeLabel(["Wellness Check", "Companionship"], "personal_care")).toBe(
      "Wellness Check, Companionship",
    );
    expect(serviceTypeLabel([], "regular_visit")).toBe("Regular Visit");
    expect(serviceTypeLabel(["  "], "")).toBe("");
    expect(recordFilename("O'Brien", "2026-10-19")).toBe("client-service-record-OBrien-2026-10-19.pdf");
    expect(recordFilename("Van Dyke", "2026-10-19")).toBe("client-service-record-Van-Dyke-2026-10-19.pdf");
    expect(recordFilename("   ", "2026-10-19")).toBe("client-service-record-client-2026-10-19.pdf");
    const visit = { completed: true, dailyVisitStatus: "completed" };
    expect(isClientServiceRecordAvailable("completed", [visit])).toBe(true);
    expect(isClientServiceRecordAvailable("completed", [])).toBe(false);
    expect(isClientServiceRecordAvailable("scheduled", [visit])).toBe(false);
    expect(isClientServiceRecordAvailable("cancelled", [visit])).toBe(false);
    expect(isClientServiceRecordAvailable("completed", [{ completed: true, dailyVisitStatus: "cancelled" }])).toBe(
      false,
    );
    expect(isClientServiceRecordAvailable("completed", [{ completed: false, dailyVisitStatus: "Completed" }])).toBe(
      true,
    );
  });
});

describe("closed sets", () => {
  it("accepts the decided severity and proficiency values", () => {
    for (const value of ["low", "moderate", "high", "other"]) {
      expect(parseSeverity(value)).toBe(value);
    }
    for (const value of ["native", "fluent", "intermediate", "basic", "other"]) {
      expect(parseProficiency(value)).toBe(value);
    }
  });

  it("rejects values outside the closed sets", () => {
    expect(() => parseSeverity("medium")).toThrow(ClosedSetError);
    expect(() => parseSeverity("critical")).toThrow(ClosedSetError);
    expect(() => parseProficiency("advanced")).toThrow(ClosedSetError);
  });

  it("requires an admin note only when the value is other", () => {
    expect(adminNoteForOther("other", "  observed at home  ", "severity")).toBe("observed at home");
    expect(adminNoteForOther("moderate", null, "severity")).toBeNull();
    expect(() => adminNoteForOther("other", "  ", "proficiency")).toThrow(ClosedSetError);
    expect(() => adminNoteForOther("native", "hidden", "proficiency")).toThrow(ClosedSetError);
  });
});

describe("timezone calendar dates", () => {
  it("uses America/Vancouver when the header is missing or invalid", () => {
    expect(resolveTimeZone(undefined)).toBe("America/Vancouver");
    expect(resolveTimeZone("")).toBe("America/Vancouver");
    expect(resolveTimeZone("Not/AZone")).toBe("America/Vancouver");
    expect(resolveTimeZone("America/Vancouver")).toBe("America/Vancouver");
  });

  it("keeps Vancouver and Auckland on opposite sides of the date line boundary", () => {
    const instant = new Date("2026-10-20T06:30:00.000Z");
    expect(calendarDateInTimeZone(instant, "America/Vancouver")).toBe("2026-10-19");
    expect(calendarDateInTimeZone(instant, "Pacific/Auckland")).toBe("2026-10-20");
    expect(calendarDateInTimeZone(new Date("2026-10-20T07:00:00.000Z"), "America/Vancouver")).toBe(
      "2026-10-20",
    );
  });
});

describe("duration labels", () => {
  it("writes decimal hours as hours and minutes", () => {
    expect(formatDurationHours(1.5)).toBe("1 hour and 30 minutes");
    expect(formatDurationHours(1.73)).toBe("1 hour and 44 minutes");
    expect(formatDurationHours(1.7)).toBe("1 hour and 42 minutes");
    expect(formatDurationHours(1)).toBe("1 hour");
    expect(formatDurationHours(2)).toBe("2 hours");
    expect(formatDurationHours(0.5)).toBe("30 minutes");
    expect(formatDurationHours(2 + 1 / 60)).toBe("2 hours and 1 minute");
    expect(formatDurationHours(0)).toBe("0 minutes");
    expect(formatDurationHours(null)).toBeNull();
  });
});

describe("visit presentation", () => {
  const base = {
    appointmentStatus: "scheduled",
    recordStatus: "active",
    scheduledDate: "2026-10-19",
    endDate: "2026-11-02",
    cancellationReason: null,
  };

  it("marks an untouched day inside the range as pending and active", () => {
    expect(presentVisit(base, [], "2026-10-19")).toMatchObject({
      completedToday: false,
      activeToday: true,
      dailyVisitStatus: "pending",
      checkInTime: null,
    });
  });

  it("keeps a future day inactive while a checked-in today stays pending", () => {
    expect(presentVisit(base, [], "2026-10-18").activeToday).toBe(false);
    const checkedIn = presentVisit(
      base,
      [
        {
          serviceDate: "2026-10-19",
          dailyVisitStatus: "pending",
          completed: false,
          checkInAt: new Date("2026-10-19T16:05:00.000Z"),
          checkOutAt: null,
        },
      ],
      "2026-10-19",
    );
    expect(checkedIn).toMatchObject({
      dailyVisitStatus: "pending",
      activeToday: true,
      completedToday: false,
      checkInTime: "2026-10-19T16:05:00.000Z",
    });
  });

  it("shows a past completed day without calling it completed today", () => {
    const presentation = presentVisit(
      { ...base, scheduledDate: "2026-10-18", endDate: "2026-10-18", appointmentStatus: "completed" },
      [
        {
          serviceDate: "2026-10-18",
          dailyVisitStatus: "completed",
          completed: true,
          checkInAt: new Date("2026-10-18T16:00:00.000Z"),
          checkOutAt: new Date("2026-10-18T18:00:00.000Z"),
        },
      ],
      "2026-10-19",
    );
    expect(presentation).toMatchObject({
      completedToday: false,
      activeToday: false,
      dailyVisitStatus: "completed",
    });
  });

  it("uses the scheduled window stored on the day being presented", () => {
    const presentation = presentVisit(
      { ...base, endDate: "2026-10-20" },
      [
        {
          serviceDate: "2026-10-19",
          dailyVisitStatus: "completed",
          completed: true,
          checkInAt: new Date("2026-10-19T15:00:00.000Z"),
          checkOutAt: new Date("2026-10-19T19:00:00.000Z"),
          scheduledStartTime: "08:00",
          scheduledEndTime: "12:00",
        },
        {
          serviceDate: "2026-10-20",
          dailyVisitStatus: "completed",
          completed: true,
          checkInAt: new Date("2026-10-20T20:00:00.000Z"),
          checkOutAt: new Date("2026-10-20T21:00:00.000Z"),
          scheduledStartTime: "13:00",
          scheduledEndTime: "14:00",
        },
      ],
      "2026-10-19",
    );
    expect(presentation).toMatchObject({
      scheduledStartTime: "08:00",
      scheduledEndTime: "12:00",
      checkInTime: "2026-10-19T15:00:00.000Z",
    });
  });

  it("cancels the visible day without turning record status into the visit state", () => {
    expect(
      presentVisit(
        { ...base, appointmentStatus: "cancelled", cancellationReason: "Family requested a different day." },
        [],
        "2026-10-19",
      ),
    ).toMatchObject({
      completedToday: false,
      activeToday: false,
      dailyVisitStatus: "cancelled",
      cancellationReason: "Family requested a different day.",
    });
  });
});

describe("redaction and server errors", () => {
  it("removes secrets from log metadata", () => {
    expect(
      redact({
        password: "hunter2",
        accessToken: "abc",
        jwt: "jwt-value",
        assertion: "assertion-value",
        nested: { refreshToken: "def" },
      }),
    ).toEqual({
      password: "[redacted]",
      accessToken: "[redacted]",
      jwt: "[redacted]",
      assertion: "[redacted]",
      nested: { refreshToken: "[redacted]" },
    });
  });

  it("writes integration outcomes with ids only", () => {
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      logIntegration("succeeded", { integration: "meta", externalId: "444", leadId: "lead-1" });
      logIntegration("failed", { integration: "zoho", leadId: "lead-1", noteId: "note-1" });
      const lines = [...info.mock.calls, ...error.mock.calls].map((call) => String(call[0]));
      expect(JSON.parse(lines[0] ?? "{}")).toEqual({
        level: "info",
        message: "integration sync succeeded",
        integration: "meta",
        success: true,
        externalId: "444",
        leadId: "lead-1",
      });
      expect(JSON.parse(lines[1] ?? "{}")).toEqual({
        level: "error",
        message: "integration sync failed",
        integration: "zoho",
        success: false,
        leadId: "lead-1",
        noteId: "note-1",
      });
      expect(lines.join("\n")).not.toContain("hunter2");
    } finally {
      info.mockRestore();
      error.mockRestore();
    }
  });

  it("returns the documented 500 body without echoing the thrown message", () => {
    const response = {
      statusCode: 0,
      body: undefined as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(body: unknown) {
        this.body = body;
        return this;
      },
    };
    errorHandler(
      new Error("password hunter2 token secret"),
      { method: "GET", path: "/api/v1/clients/1" } as never,
      response as never,
      (() => undefined) as never,
    );
    expect(response.statusCode).toBe(500);
    expect(response.body).toEqual({
      message: "Something went wrong. Please try again later.",
      code: "SERVER_ERROR",
      errors: {},
      error: {
        message: "Something went wrong. Please try again later.",
        code: "SERVER_ERROR",
        fields: {},
      },
    });
    expect(JSON.stringify(response.body)).not.toContain("hunter2");
  });
});
