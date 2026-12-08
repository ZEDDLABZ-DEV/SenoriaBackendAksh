import { randomUUID } from "node:crypto";
import zlib from "node:zlib";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { CLIENT_SERVICE_RECORD_UNAVAILABLE } from "../src/services/clientServiceRecord";
import { prisma } from "../src/lib/prisma";
import {
  PASSWORD,
  auth,
  createAppointment,
  createClientFor,
  createPlan,
  createUser,
  login,
  prepare,
  restoreClock,
  testApp,
} from "./helpers";

const app = testApp();

beforeEach(async () => {
  await prepare();
});

afterAll(() => {
  restoreClock();
});

async function adminToken() {
  const admin = await createUser({
    role: "ADMIN",
    email: "admin@example.com",
    firstName: "Ada",
    lastName: "Admin",
  });
  const response = await request(app).post("/api/v1/auth/login").send({
    email: admin.email,
    password: PASSWORD,
  });
  return { admin, token: response.body.data.accessToken as string };
}

async function seedDay() {
  const caregiver = await createUser({
    email: "caregiver@example.com",
    firstName: "Alex",
    lastName: "Rivera",
  });
  const client = await createClientFor(caregiver.id, { firstName: "Margaret", lastName: "Chen" });
  const plan = await createPlan(client.id);
  const completedAppointment = await createAppointment({
    clientId: client.id,
    caregiverId: caregiver.id,
    carePlanId: plan.id,
    scheduledDate: "2026-10-19",
    description: "Morning personal care",
  });
  const visit = await prisma.appointmentDailyVisit.create({
    data: {
      id: randomUUID(),
      appointmentId: completedAppointment.id,
      serviceDate: new Date("2026-10-19T00:00:00.000Z"),
      dailyVisitStatus: "completed",
      completed: true,
      active: false,
      checkInAt: new Date("2026-10-19T16:05:00.000Z"),
      checkOutAt: new Date("2026-10-19T20:00:00.000Z"),
    },
  });
  await prisma.careItemCompletion.create({
    data: {
      id: randomUUID(),
      carePlanId: plan.id,
      itemType: "task",
      itemId: plan.tasks[0].id,
      serviceDate: new Date("2026-10-19T00:00:00.000Z"),
      completed: true,
      caregiverId: caregiver.id,
    },
  });
  const pendingAppointment = await createAppointment({
    clientId: client.id,
    caregiverId: caregiver.id,
    carePlanId: plan.id,
    scheduledDate: "2026-10-19",
    description: "Afternoon check",
  });
  const pendingVisit = await prisma.appointmentDailyVisit.create({
    data: {
      id: randomUUID(),
      appointmentId: pendingAppointment.id,
      serviceDate: new Date("2026-10-19T00:00:00.000Z"),
      dailyVisitStatus: "pending",
      completed: false,
      active: true,
      checkInAt: new Date("2026-10-19T22:00:00.000Z"),
    },
  });
  await createAppointment({
    clientId: client.id,
    caregiverId: caregiver.id,
    carePlanId: plan.id,
    scheduledDate: "2026-10-19",
    appointmentStatus: "cancelled",
    description: "Cancelled visit",
  });
  await createAppointment({
    clientId: client.id,
    caregiverId: caregiver.id,
    carePlanId: plan.id,
    scheduledDate: "2026-10-18",
    description: "Yesterday",
  });
  return { caregiver, client, plan, visit, pendingVisit };
}

describe("visit reports", () => {
  it("lists a completed day with late arrival, checklist, and window totals", async () => {
    const { token } = await adminToken();
    const { caregiver, plan, visit } = await seedDay();

    const report = await request(app)
      .get("/api/v1/admin/reports/visits?period=daily&date=2026-10-19")
      .set(auth(token));
    expect(report.status).toBe(200);
    expect(report.body.data).toMatchObject({
      period: "daily",
      from: "2026-10-19",
      to: "2026-10-19",
      timeZone: "America/Vancouver",
      filters: { caregiverId: null, clientId: null, status: "completed" },
      summary: {
        scheduledDays: 2,
        completedDays: 1,
        pendingDays: 1,
        missedDays: 0,
        cancelledDays: 1,
        totalHours: 3.92,
        totalHoursLabel: "3 hours and 55 minutes",
        averageHours: 3.92,
        averageHoursLabel: "3 hours and 55 minutes",
        completionRate: 0.5,
      },
    });
    expect(report.body.data.meta.total).toBe(1);
    expect(report.body.data.data).toHaveLength(1);
    const row = report.body.data.data[0];
    expect(row).toMatchObject({
      dailyVisitId: visit.id,
      status: "completed",
      canAdjustHours: true,
      canAdjustTimes: true,
      clientServiceRecordAvailable: false,
      scheduledStartTime: "09:00",
      scheduledEndTime: "10:30",
      scheduledHours: 1.5,
      scheduledHoursLabel: "1 hour and 30 minutes",
      checkInAt: "2026-10-19T16:05:00.000Z",
      completedAt: "2026-10-19T20:00:00.000Z",
      originalHours: 3.92,
      originalHoursLabel: "3 hours and 55 minutes",
      adjustedHours: null,
      adjustedHoursLabel: null,
      hoursUsed: 3.92,
      hoursUsedLabel: "3 hours and 55 minutes",
      arrival: {
        status: "late",
        minutesLate: 5,
        minutesEarly: 0,
      },
      counts: {
        tasks: { completed: 1, total: 1 },
        medications: { completed: 0, total: 1 },
        diet: { completed: 0, total: 1 },
        hygiene: { completed: 0, total: 1 },
      },
    });
    const task = row.items.find((item: { itemType: string }) => item.itemType === "task");
    expect(task).toMatchObject({
      itemId: plan.tasks[0].id,
      name: "Mobility walk",
      completed: true,
      caregiver: { id: caregiver.id, firstName: "Alex", lastName: "Rivera" },
    });
    expect(task.completedAt).toEqual(expect.any(String));
    const medication = row.items.find((item: { itemType: string }) => item.itemType === "medication");
    expect(medication.completed).toBe(false);
    expect(medication.completedAt).toBeNull();

    const pending = await request(app)
      .get("/api/v1/admin/reports/visits?period=daily&date=2026-10-19&status=pending")
      .set(auth(token));
    expect(pending.body.data.data).toHaveLength(1);
    expect(pending.body.data.data[0].status).toBe("pending");
    expect(pending.body.data.data[0].canAdjustHours).toBe(false);
    expect(pending.body.data.data[0].canAdjustTimes).toBe(false);
    expect(pending.body.data.data[0].clientServiceRecordAvailable).toBe(false);
    expect(pending.body.data.summary.completedDays).toBe(1);

    const missed = await request(app)
      .get("/api/v1/admin/reports/visits?period=custom&from=2026-10-18&to=2026-10-19&status=missed")
      .set(auth(token));
    expect(missed.status).toBe(200);
    expect(missed.body.data.data).toHaveLength(1);
    expect(missed.body.data.data[0].serviceDate).toBe("2026-10-18");
    expect(missed.body.data.data[0].arrival.status).toBe("no_check_in");
  });

  it("keeps the original times when an admin corrects hours", async () => {
    const { admin, token } = await adminToken();
    const { visit, pendingVisit } = await seedDay();

    const first = await request(app)
      .post(`/api/v1/admin/reports/visits/${visit.id}/hours`)
      .set(auth(token))
      .send({ adjustedHours: 6.5, reason: "Forgot to check out" });
    expect(first.status).toBe(200);
    expect(first.body.message).toBe("Hours corrected");
    expect(first.body.data).toMatchObject({
      checkInAt: "2026-10-19T16:05:00.000Z",
      completedAt: "2026-10-19T20:00:00.000Z",
      originalHours: 3.92,
      adjustedHours: 6.5,
      adjustedHoursLabel: "6 hours and 30 minutes",
      hoursUsed: 6.5,
      hoursUsedLabel: "6 hours and 30 minutes",
      arrival: { status: "late", minutesLate: 5 },
    });
    expect(first.body.data.adjustments).toHaveLength(1);
    expect(first.body.data.adjustments[0]).toMatchObject({
      adjustedHours: 6.5,
      reason: "Forgot to check out",
      admin: { id: admin.id, firstName: "Ada", lastName: "Admin" },
    });

    const second = await request(app)
      .post(`/api/v1/admin/reports/visits/${visit.id}/hours`)
      .set(auth(token))
      .send({ adjustedHours: 7.25, reason: "Family confirmed the later departure" });
    expect(second.status).toBe(200);
    expect(second.body.data.adjustedHours).toBe(7.25);
    expect(second.body.data.hoursUsed).toBe(7.25);
    expect(second.body.data.originalHours).toBe(3.92);
    expect(second.body.data.adjustments.map((entry: { adjustedHours: number }) => entry.adjustedHours)).toEqual([
      7.25,
      6.5,
    ]);

    const stored = await prisma.appointmentDailyVisit.findUniqueOrThrow({ where: { id: visit.id } });
    expect(stored.checkInAt?.toISOString()).toBe("2026-10-19T16:05:00.000Z");
    expect(stored.checkOutAt?.toISOString()).toBe("2026-10-19T20:00:00.000Z");
    const logs = await prisma.auditLog.findMany({
      where: { entityId: visit.id, action: "visit_hours_adjusted" },
      orderBy: { createdAt: "asc" },
    });
    expect(logs).toHaveLength(2);
    expect(logs[0].actorUserId).toBe(admin.id);

    const report = await request(app)
      .get("/api/v1/admin/reports/visits?period=daily&date=2026-10-19")
      .set(auth(token));
    expect(report.body.data.summary.totalHours).toBe(7.25);
    expect(report.body.data.summary.averageHours).toBe(7.25);

    const blocked = await request(app)
      .post(`/api/v1/admin/reports/visits/${pendingVisit.id}/hours`)
      .set(auth(token))
      .send({ adjustedHours: 2, reason: "Not finished" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toBe("Hours can be corrected only after the day is marked complete");

    const missing = await request(app)
      .post("/api/v1/admin/reports/visits/00000000-0000-4000-8000-000000000099/hours")
      .set(auth(token))
      .send({ adjustedHours: 2, reason: "Missing visit" });
    expect(missing.status).toBe(404);

    const invalid = await request(app)
      .post(`/api/v1/admin/reports/visits/${visit.id}/hours`)
      .set(auth(token))
      .send({ adjustedHours: 24.001, reason: " " });
    expect(invalid.status).toBe(422);
    expect(invalid.body.errors.adjustedHours[0]).toMatch(/0 to 24|2 decimal/);
    expect(invalid.body.errors.reason[0]).toBe("reason is required");
  });

  it("filters by caregiver and resolves weekly, monthly, and custom ranges", async () => {
    const { token } = await adminToken();
    const { caregiver } = await seedDay();
    const other = await createUser({ email: "other@example.com", firstName: "Sam", lastName: "Lee" });

    const own = await request(app)
      .get(`/api/v1/admin/reports/visits?period=daily&date=2026-10-19&caregiverId=${caregiver.id}&status=all`)
      .set(auth(token));
    expect(own.status).toBe(200);
    expect(own.body.data.data.length).toBeGreaterThan(0);
    expect(own.body.data.data.every((row: { caregiver: { id: string } }) => row.caregiver.id === caregiver.id)).toBe(
      true,
    );

    const none = await request(app)
      .get(`/api/v1/admin/reports/visits?period=daily&date=2026-10-19&caregiverId=${other.id}&status=all`)
      .set(auth(token));
    expect(none.body.data.data).toEqual([]);
    expect(none.body.data.summary.scheduledDays).toBe(0);
    expect(none.body.data.summary.completionRate).toBeNull();

    const weekly = await request(app)
      .get("/api/v1/admin/reports/visits?period=weekly&date=2026-10-19&status=all")
      .set(auth(token));
    expect(new Date(`${weekly.body.data.from}T00:00:00.000Z`).getUTCDay()).toBe(1);
    expect(new Date(`${weekly.body.data.to}T00:00:00.000Z`).getUTCDay()).toBe(0);
    expect(weekly.body.data.from).toBe("2026-10-19");
    expect(weekly.body.data.to).toBe("2026-10-25");

    const monthly = await request(app)
      .get("/api/v1/admin/reports/visits?period=monthly&date=2026-10-19&status=all")
      .set(auth(token));
    expect(monthly.body.data.from).toBe("2026-10-01");
    expect(monthly.body.data.to).toBe("2026-10-31");

    const custom = await request(app)
      .get("/api/v1/admin/reports/visits?period=custom&from=2026-10-01&to=2027-10-02")
      .set(auth(token));
    expect(custom.status).toBe(422);
    expect(custom.body.errors.to[0]).toMatch(/366/);
  });

  it("exports the filtered report as a PDF and refuses caregivers", async () => {
    const { token } = await adminToken();
    await seedDay();
    const caregiver = await createUser({ email: "phone@example.com" });
    const session = await login(app, caregiver.email);

    const pdf = await request(app)
      .get("/api/v1/admin/reports/visits/export.pdf?period=daily&date=2026-10-19")
      .set(auth(token))
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => callback(null, Buffer.concat(chunks)));
      });
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toMatch(/application\/pdf/);
    expect(pdf.headers["content-disposition"]).toBe(
      'attachment; filename="visit-report-2026-10-19-to-2026-10-19.pdf"',
    );
    expect(pdf.body.subarray(0, 5).toString()).toBe("%PDF-");

    const denied = await request(app)
      .get("/api/v1/admin/reports/visits?period=daily&date=2026-10-19")
      .set(auth(session.body.data.accessToken as string));
    expect(denied.status).toBe(403);

    const deniedPdf = await request(app)
      .get("/api/v1/admin/reports/visits/export.pdf?period=daily")
      .set(auth(session.body.data.accessToken as string));
    expect(deniedPdf.status).toBe(403);

    const deniedHours = await request(app)
      .post("/api/v1/admin/reports/visits/00000000-0000-4000-8000-000000000099/hours")
      .set(auth(session.body.data.accessToken as string))
      .send({ adjustedHours: 1, reason: "No" });
    expect(deniedHours.status).toBe(403);

    const deniedTimes = await request(app)
      .post("/api/v1/admin/reports/visits/00000000-0000-4000-8000-000000000099/times")
      .set(auth(session.body.data.accessToken as string))
      .send({ checkInAt: "2026-10-19T16:00:00.000Z", reason: "No" });
    expect(deniedTimes.status).toBe(403);
  });

  it("corrects one completed day's times and shows them on appointments", async () => {
    const { admin, token } = await adminToken();
    const caregiver = await createUser({
      email: "caregiver@example.com",
      firstName: "Alex",
      lastName: "Rivera",
    });
    const client = await createClientFor(caregiver.id, { firstName: "Margaret", lastName: "Chen" });
    const plan = await createPlan(client.id);
    const appointment = await createAppointment({
      clientId: client.id,
      caregiverId: caregiver.id,
      carePlanId: plan.id,
      scheduledDate: "2026-10-19",
      description: "Morning personal care",
    });
    const visit = await prisma.appointmentDailyVisit.create({
      data: {
        id: randomUUID(),
        appointmentId: appointment.id,
        serviceDate: new Date("2026-10-19T00:00:00.000Z"),
        dailyVisitStatus: "completed",
        completed: true,
        active: false,
        checkInAt: new Date("2026-10-19T16:05:00.000Z"),
        checkOutAt: new Date("2026-10-19T20:00:00.000Z"),
      },
    });
    await prisma.carePlanCheckIn.create({
      data: {
        id: randomUUID(),
        carePlanId: plan.id,
        appointmentId: appointment.id,
        caregiverId: caregiver.id,
        checkedInAt: new Date("2026-10-19T16:05:00.000Z"),
        serviceDate: new Date("2026-10-19T00:00:00.000Z"),
      },
    });
    const span = await createAppointment({
      clientId: client.id,
      caregiverId: caregiver.id,
      carePlanId: plan.id,
      scheduledDate: "2026-10-18",
      endDate: "2026-10-19",
      description: "Two day visit",
    });
    const firstDay = await prisma.appointmentDailyVisit.create({
      data: {
        id: randomUUID(),
        appointmentId: span.id,
        serviceDate: new Date("2026-10-18T00:00:00.000Z"),
        dailyVisitStatus: "completed",
        completed: true,
        active: false,
        checkInAt: new Date("2026-10-18T16:00:00.000Z"),
        checkOutAt: new Date("2026-10-18T17:00:00.000Z"),
      },
    });
    await prisma.appointmentDailyVisit.create({
      data: {
        id: randomUUID(),
        appointmentId: span.id,
        serviceDate: new Date("2026-10-19T00:00:00.000Z"),
        dailyVisitStatus: "completed",
        completed: true,
        active: false,
        checkInAt: new Date("2026-10-19T17:00:00.000Z"),
        checkOutAt: new Date("2026-10-19T18:00:00.000Z"),
      },
    });
    const pendingAppointment = await createAppointment({
      clientId: client.id,
      caregiverId: caregiver.id,
      carePlanId: plan.id,
      scheduledDate: "2026-10-19",
      description: "Afternoon check",
    });
    const pendingVisit = await prisma.appointmentDailyVisit.create({
      data: {
        id: randomUUID(),
        appointmentId: pendingAppointment.id,
        serviceDate: new Date("2026-10-19T00:00:00.000Z"),
        dailyVisitStatus: "pending",
        completed: false,
        active: true,
        checkInAt: new Date("2026-10-19T22:00:00.000Z"),
      },
    });

    const corrected = await request(app)
      .post(`/api/v1/admin/reports/visits/${visit.id}/times`)
      .set(auth(token))
      .send({
        scheduledStartTime: "08:00",
        scheduledEndTime: "12:00",
        checkInAt: "2026-10-19T15:00:00.000Z",
        completedAt: "2026-10-19T19:00:00.000Z",
        reason: "Family confirmed the earlier start",
      });
    expect(corrected.status).toBe(200);
    expect(corrected.body.message).toBe("Times corrected");
    expect(corrected.body.data).toMatchObject({
      dailyVisitId: visit.id,
      canAdjustTimes: true,
      scheduledStartTime: "08:00",
      scheduledEndTime: "12:00",
      scheduledHours: 4,
      checkInAt: "2026-10-19T15:00:00.000Z",
      completedAt: "2026-10-19T19:00:00.000Z",
      originalHours: 4,
      adjustedHours: null,
      hoursUsed: 4,
      arrival: { status: "on_time", minutesLate: 0, minutesEarly: 0 },
    });
    expect(corrected.body.data.timeAdjustments).toHaveLength(1);
    expect(corrected.body.data.timeAdjustments[0]).toMatchObject({
      reason: "Family confirmed the earlier start",
      previousScheduledStartTime: "09:00",
      previousScheduledEndTime: "10:30",
      scheduledStartTime: "08:00",
      scheduledEndTime: "12:00",
      previousCheckInAt: "2026-10-19T16:05:00.000Z",
      previousCompletedAt: "2026-10-19T20:00:00.000Z",
      checkInAt: "2026-10-19T15:00:00.000Z",
      completedAt: "2026-10-19T19:00:00.000Z",
      admin: { id: admin.id, firstName: "Ada", lastName: "Admin" },
    });

    const storedAppointment = await prisma.appointment.findUniqueOrThrow({ where: { id: appointment.id } });
    expect(storedAppointment.startTime).toBe("09:00");
    expect(storedAppointment.endTime).toBe("10:30");
    expect(storedAppointment.durationMinutes).toBe(90);
    const storedVisit = await prisma.appointmentDailyVisit.findUniqueOrThrow({ where: { id: visit.id } });
    expect(storedVisit.scheduledStartTime).toBe("08:00");
    expect(storedVisit.scheduledEndTime).toBe("12:00");
    expect(storedVisit.checkInAt?.toISOString()).toBe("2026-10-19T15:00:00.000Z");
    expect(storedVisit.checkOutAt?.toISOString()).toBe("2026-10-19T19:00:00.000Z");
    const checkIn = await prisma.carePlanCheckIn.findFirstOrThrow({ where: { appointmentId: appointment.id } });
    expect(checkIn.checkedInAt.toISOString()).toBe("2026-10-19T15:00:00.000Z");

    const detail = await request(app).get(`/api/v1/appointments/${appointment.id}`).set(auth(token));
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({
      startTime: "08:00",
      endTime: "12:00",
      duration: 240,
      checkInTime: "2026-10-19T15:00:00.000Z",
      checkOutTime: "2026-10-19T19:00:00.000Z",
    });
    const caregiverSession = await login(app, caregiver.email);
    const caregiverDetail = await request(app)
      .get(`/api/v1/appointments/${appointment.id}`)
      .set(auth(caregiverSession.body.data.accessToken as string));
    expect(caregiverDetail.status).toBe(200);
    expect(caregiverDetail.body.data).toMatchObject({
      startTime: "08:00",
      endTime: "12:00",
      duration: 240,
      checkInTime: "2026-10-19T15:00:00.000Z",
      checkOutTime: "2026-10-19T19:00:00.000Z",
    });

    const list = await request(app).get("/api/v1/appointments").set(auth(token));
    const listed = list.body.data.data.find((row: { id: string }) => row.id === appointment.id);
    const listedSpan = list.body.data.data.find((row: { id: string }) => row.id === span.id);
    expect(listed).toMatchObject({ startTime: "08:00", endTime: "12:00" });
    expect(listedSpan).toMatchObject({ startTime: "09:00", endTime: "10:30" });

    const schedule = await request(app)
      .get("/api/v1/schedule")
      .query({ from: "2026-10-18", to: "2026-10-19", caregiverIds: caregiver.id })
      .set(auth(token));
    const visitsOn = (date: string) =>
      schedule.body.data.caregivers[0].days.find((day: { date: string }) => day.date === date).visits;
    expect(visitsOn("2026-10-19").find((row: { appointmentId: string }) => row.appointmentId === appointment.id)).toMatchObject({
      startTime: "08:00",
      endTime: "12:00",
      durationMinutes: 240,
      checkInAt: "2026-10-19T15:00:00.000Z",
      checkOutAt: "2026-10-19T19:00:00.000Z",
    });

    const earlierDay = await request(app)
      .post(`/api/v1/admin/reports/visits/${firstDay.id}/times`)
      .set(auth(token))
      .send({
        scheduledStartTime: "07:00",
        scheduledEndTime: "08:00",
        reason: "That morning started earlier",
      });
    expect(earlierDay.status).toBe(200);
    expect(earlierDay.body.data).toMatchObject({
      serviceDate: "2026-10-18",
      scheduledStartTime: "07:00",
      scheduledEndTime: "08:00",
      scheduledHours: 1,
      checkInAt: "2026-10-18T16:00:00.000Z",
      completedAt: "2026-10-18T17:00:00.000Z",
    });
    const bothDays = await request(app)
      .get("/api/v1/admin/reports/visits?period=custom&from=2026-10-18&to=2026-10-19&status=all")
      .set(auth(token));
    const spanRows = bothDays.body.data.data.filter((row: { appointmentId: string }) => row.appointmentId === span.id);
    expect(spanRows.find((row: { serviceDate: string }) => row.serviceDate === "2026-10-18")).toMatchObject({
      scheduledStartTime: "07:00",
      scheduledEndTime: "08:00",
    });
    expect(spanRows.find((row: { serviceDate: string }) => row.serviceDate === "2026-10-19")).toMatchObject({
      scheduledStartTime: "09:00",
      scheduledEndTime: "10:30",
      scheduledHours: 1.5,
    });
    const spanDetail = await request(app).get(`/api/v1/appointments/${span.id}`).set(auth(token));
    expect(spanDetail.body.data).toMatchObject({
      startTime: "09:00",
      endTime: "10:30",
      duration: 90,
      checkInTime: "2026-10-19T17:00:00.000Z",
      checkOutTime: "2026-10-19T18:00:00.000Z",
    });
    const afterSchedule = await request(app)
      .get("/api/v1/schedule")
      .query({ from: "2026-10-18", to: "2026-10-19", caregiverIds: caregiver.id })
      .set(auth(token));
    const scheduledOn = (date: string) =>
      afterSchedule.body.data.caregivers[0].days.find((day: { date: string }) => day.date === date).visits;
    expect(scheduledOn("2026-10-18").find((row: { appointmentId: string }) => row.appointmentId === span.id)).toMatchObject({
      startTime: "07:00",
      endTime: "08:00",
      durationMinutes: 60,
    });
    expect(scheduledOn("2026-10-19").find((row: { appointmentId: string }) => row.appointmentId === span.id)).toMatchObject({
      startTime: "09:00",
      endTime: "10:30",
      durationMinutes: 90,
    });
    const storedSpan = await prisma.appointment.findUniqueOrThrow({ where: { id: span.id } });
    expect(storedSpan.startTime).toBe("09:00");
    expect(storedSpan.endTime).toBe("10:30");

    const hours = await request(app)
      .post(`/api/v1/admin/reports/visits/${visit.id}/hours`)
      .set(auth(token))
      .send({ adjustedHours: 6.5, reason: "Bill the confirmed hours" });
    expect(hours.status).toBe(200);
    const later = await request(app)
      .post(`/api/v1/admin/reports/visits/${visit.id}/times`)
      .set(auth(token))
      .send({ completedAt: "2026-10-19T20:00:00.000Z", reason: "Checkout was an hour later" });
    expect(later.status).toBe(200);
    expect(later.body.data).toMatchObject({
      scheduledStartTime: "08:00",
      scheduledEndTime: "12:00",
      checkInAt: "2026-10-19T15:00:00.000Z",
      completedAt: "2026-10-19T20:00:00.000Z",
      originalHours: 5,
      adjustedHours: 6.5,
      hoursUsed: 6.5,
    });
    expect(later.body.data.timeAdjustments[0]).toMatchObject({
      previousScheduledStartTime: null,
      scheduledStartTime: null,
      previousCheckInAt: "2026-10-19T15:00:00.000Z",
      previousCompletedAt: "2026-10-19T19:00:00.000Z",
      completedAt: "2026-10-19T20:00:00.000Z",
    });

    const blocked = await request(app)
      .post(`/api/v1/admin/reports/visits/${pendingVisit.id}/times`)
      .set(auth(token))
      .send({ checkInAt: "2026-10-19T16:00:00.000Z", reason: "Not finished" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toBe("Times can be corrected only after the day is marked complete");

    const missing = await request(app)
      .post("/api/v1/admin/reports/visits/00000000-0000-4000-8000-000000000099/times")
      .set(auth(token))
      .send({ checkInAt: "2026-10-19T16:00:00.000Z", reason: "Missing visit" });
    expect(missing.status).toBe(404);

    const halfWindow = await request(app)
      .post(`/api/v1/admin/reports/visits/${visit.id}/times`)
      .set(auth(token))
      .send({ scheduledStartTime: "08:00", reason: "Only the start" });
    expect(halfWindow.status).toBe(422);
    expect(halfWindow.body.errors.scheduledEndTime[0]).toBe(
      "scheduledStartTime and scheduledEndTime must be sent together",
    );

    const backwards = await request(app)
      .post(`/api/v1/admin/reports/visits/${visit.id}/times`)
      .set(auth(token))
      .send({ completedAt: "2026-10-19T14:00:00.000Z", reason: "Too early" });
    expect(backwards.status).toBe(422);
    expect(backwards.body.errors.completedAt[0]).toBe("completedAt must be at or after checkInAt");

    const tooLong = await request(app)
      .post(`/api/v1/admin/reports/visits/${visit.id}/times`)
      .set(auth(token))
      .send({ completedAt: "2026-10-20T15:01:00.000Z", reason: "More than a day" });
    expect(tooLong.status).toBe(422);
    expect(tooLong.body.errors.completedAt[0]).toBe("completedAt must be at most 24 hours after checkInAt");

    const empty = await request(app)
      .post(`/api/v1/admin/reports/visits/${visit.id}/times`)
      .set(auth(token))
      .send({ reason: "Nothing changed" });
    expect(empty.status).toBe(422);
    expect(empty.body.errors.body[0]).toBe("At least one time is required");

    const logs = await prisma.auditLog.findMany({
      where: { entityId: visit.id, action: "visit_times_adjusted" },
    });
    expect(logs).toHaveLength(2);
    expect(logs.every((entry) => entry.actorUserId === admin.id)).toBe(true);
  });
});

interface PdfOp {
  size: number;
  x: number;
  y: number;
  text: string;
}

function pdfStreams(buffer: Buffer): string {
  const latin = buffer.toString("latin1");
  const chunks: string[] = [];
  const marker = /stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(latin))) {
    const start = match.index + match[0].length;
    const end = latin.indexOf("endstream", start);
    if (end < 0) {
      continue;
    }
    let raw = Buffer.from(latin.slice(start, end), "latin1");
    raw = raw.subarray(0, raw.length - (raw.at(-1) === 10 ? 1 : 0));
    if (raw.at(-1) === 13) {
      raw = raw.subarray(0, raw.length - 1);
    }
    const dict = latin.slice(Math.max(0, match.index - 200), match.index);
    if (dict.includes("FlateDecode")) {
      try {
        chunks.push(zlib.inflateSync(raw).toString("latin1"));
      } catch {
        continue;
      }
    } else if (raw.includes("BT") || raw.includes("Tj")) {
      chunks.push(raw.toString("latin1"));
    }
  }
  return chunks.join("\n");
}

function pdfOps(buffer: Buffer): PdfOp[] {
  const ops: PdfOp[] = [];
  for (const block of pdfStreams(buffer).split("BT").slice(1)) {
    const body = block.split("ET")[0] ?? "";
    const positioned = /1 0 0 1 ([0-9.]+) ([0-9.]+) Tm/.exec(body);
    const font = /\/F\d+ ([0-9.]+) Tf/.exec(body);
    if (!positioned || !font) {
      continue;
    }
    const parts: string[] = [];
    for (const hex of body.matchAll(/<([0-9A-Fa-f\s]+)>/g)) {
      const digits = hex[1].replace(/\s+/g, "");
      if (digits.length >= 2 && digits.length % 2 === 0) {
        parts.push(Buffer.from(digits, "hex").toString("latin1"));
      }
    }
    ops.push({
      size: Number(font[1]),
      x: Number(positioned[1]),
      y: Number(positioned[2]),
      text: parts.join(""),
    });
  }
  return ops;
}

function pdfText(buffer: Buffer): string {
  return pdfOps(buffer)
    .map((op) => op.text)
    .join("\n");
}

describe("client service record", () => {
  const serviceDate = new Date("2026-10-19T00:00:00.000Z");

  async function completeItem(
    carePlanId: string,
    itemType: string,
    itemId: string,
    caregiverId: string,
    date = serviceDate,
  ) {
    await prisma.careItemCompletion.create({
      data: {
        id: randomUUID(),
        carePlanId,
        itemType,
        itemId,
        serviceDate: date,
        completed: true,
        caregiverId,
      },
    });
  }

  it("downloads one filled page for a completed visit and hides the button otherwise", async () => {
    const { token } = await adminToken();
    const caregiver = await createUser({
      email: "caregiver@example.com",
      firstName: "Alex",
      lastName: "Rivera",
    });
    const client = await createClientFor(caregiver.id, { firstName: "Margaret", lastName: "O'Brien" });
    const plan = await createPlan(client.id);
    const shower = await prisma.careTask.create({
      data: {
        id: randomUUID(),
        carePlanId: plan.id,
        name: "  SHOWER   given ",
        frequency: "",
        description: "",
        sortOrder: 1,
      },
    });
    const foot = await prisma.careTask.create({
      data: {
        id: randomUUID(),
        carePlanId: plan.id,
        name: "Foot moisturizer",
        frequency: "",
        description: "",
        sortOrder: 2,
      },
    });
    const hair = await prisma.careTask.create({
      data: {
        id: randomUUID(),
        carePlanId: plan.id,
        name: "Hair brush",
        frequency: "",
        description: "",
        sortOrder: 3,
      },
    });
    await prisma.careTask.create({
      data: {
        id: randomUUID(),
        carePlanId: plan.id,
        name: "Grooming help",
        frequency: "",
        description: "",
        sortOrder: 4,
      },
    });
    const alphaName = `Alpha Support ${randomUUID().slice(0, 8)}`;
    const betaName = `Beta Support ${randomUUID().slice(0, 8)}`;
    const alpha = await prisma.careService.create({ data: { id: randomUUID(), name: alphaName } });
    const beta = await prisma.careService.create({ data: { id: randomUUID(), name: betaName } });
    const appointment = await createAppointment({
      clientId: client.id,
      caregiverId: caregiver.id,
      carePlanId: plan.id,
      scheduledDate: "2026-10-19",
      appointmentStatus: "completed",
      appointmentType: "personal_care",
      description: "Morning personal care",
    });
    await prisma.appointmentService.createMany({
      data: [
        { appointmentId: appointment.id, serviceId: beta.id },
        { appointmentId: appointment.id, serviceId: alpha.id },
      ],
    });
    const visit = await prisma.appointmentDailyVisit.create({
      data: {
        id: randomUUID(),
        appointmentId: appointment.id,
        serviceDate,
        dailyVisitStatus: "completed",
        completed: true,
        active: false,
        checkInAt: new Date("2026-10-19T16:05:00.000Z"),
        checkOutAt: new Date("2026-10-19T20:00:00.000Z"),
      },
    });
    await completeItem(plan.id, "task", shower.id, caregiver.id);
    await completeItem(plan.id, "task", foot.id, caregiver.id);
    await completeItem(plan.id, "task", hair.id, caregiver.id);
    await completeItem(plan.id, "medication", plan.medications[0].id, caregiver.id);
    await completeItem(plan.id, "diet", plan.diet[0].id, caregiver.id);

    const scheduled = await createAppointment({
      clientId: client.id,
      caregiverId: caregiver.id,
      carePlanId: plan.id,
      scheduledDate: "2026-10-19",
      description: "Still scheduled",
    });
    await prisma.appointmentDailyVisit.create({
      data: {
        id: randomUUID(),
        appointmentId: scheduled.id,
        serviceDate,
        dailyVisitStatus: "completed",
        completed: true,
        active: false,
        checkInAt: new Date("2026-10-19T16:00:00.000Z"),
        checkOutAt: new Date("2026-10-19T18:00:00.000Z"),
      },
    });
    const cancelled = await createAppointment({
      clientId: client.id,
      caregiverId: caregiver.id,
      carePlanId: plan.id,
      scheduledDate: "2026-10-19",
      appointmentStatus: "cancelled",
    });
    const completedWithoutVisit = await createAppointment({
      clientId: client.id,
      caregiverId: caregiver.id,
      carePlanId: plan.id,
      scheduledDate: "2026-10-19",
      appointmentStatus: "completed",
    });

    const detail = await request(app).get(`/api/v1/appointments/${appointment.id}`).set(auth(token));
    expect(detail.body.data.clientServiceRecordAvailable).toBe(true);
    const caregiverSession = await login(app, caregiver.email);
    const caregiverDetail = await request(app)
      .get(`/api/v1/appointments/${appointment.id}`)
      .set(auth(caregiverSession.body.data.accessToken as string));
    expect(caregiverDetail.body.data.clientServiceRecordAvailable).toBe(true);
    expect(
      (await request(app).get(`/api/v1/appointments/${scheduled.id}`).set(auth(token))).body.data
        .clientServiceRecordAvailable,
    ).toBe(false);
    expect(
      (await request(app).get(`/api/v1/appointments/${cancelled.id}`).set(auth(token))).body.data
        .clientServiceRecordAvailable,
    ).toBe(false);
    expect(
      (await request(app).get(`/api/v1/appointments/${completedWithoutVisit.id}`).set(auth(token))).body.data
        .clientServiceRecordAvailable,
    ).toBe(false);

    const report = await request(app)
      .get("/api/v1/admin/reports/visits?period=daily&date=2026-10-19&status=all")
      .set(auth(token));
    const rows = report.body.data.data as Array<{ appointmentId: string; clientServiceRecordAvailable: boolean }>;
    expect(rows.find((row) => row.appointmentId === appointment.id)?.clientServiceRecordAvailable).toBe(true);
    expect(rows.find((row) => row.appointmentId === scheduled.id)?.clientServiceRecordAvailable).toBe(false);
    expect(rows.find((row) => row.appointmentId === completedWithoutVisit.id)?.clientServiceRecordAvailable).toBe(
      false,
    );

    const blocked = async (id: string) => {
      const response = await request(app).get(`/api/v1/appointments/${id}/client-service-record`).set(auth(token));
      expect(response.status).toBe(409);
      expect(response.headers["content-type"]).toMatch(/application\/json/);
      expect(response.body).toMatchObject({
        message: CLIENT_SERVICE_RECORD_UNAVAILABLE,
        code: "CONFLICT",
      });
    };
    await blocked(scheduled.id);
    await blocked(cancelled.id);
    await blocked(completedWithoutVisit.id);

    const missing = await request(app)
      .get("/api/v1/appointments/00000000-0000-4000-8000-000000000099/client-service-record")
      .set(auth(token));
    expect(missing.status).toBe(404);
    const invalid = await request(app).get("/api/v1/appointments/not-an-id/client-service-record").set(auth(token));
    expect(invalid.status).toBe(404);
    const anonymous = await request(app).get(`/api/v1/appointments/${appointment.id}/client-service-record`);
    expect(anonymous.status).toBe(401);
    const forbiddenPdf = await request(app)
      .get(`/api/v1/appointments/${appointment.id}/client-service-record`)
      .set(auth(caregiverSession.body.data.accessToken as string));
    expect(forbiddenPdf.status).toBe(403);

    const pdf = await request(app).get(`/api/v1/appointments/${appointment.id}/client-service-record`).set(auth(token));
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toMatch(/application\/pdf/);
    expect(pdf.headers["content-disposition"]).toBe(
      'attachment; filename="client-service-record-OBrien-2026-10-19.pdf"',
    );
    expect(pdf.body.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.body.toString("latin1").match(/\/Type \/Page(?!s)/g)).toHaveLength(1);

    const text = pdfText(pdf.body);
    expect(text).toContain("SENORIA SENIORS");
    expect(text).toContain("Health & Living Inc.");
    expect(text).not.toContain("Senior Health & Living Inc.");
    expect(text).toContain("CLIENT SERVICE RECORD");
    expect(text).toContain("Margaret O'Brien");
    expect(text).toContain("Alex Rivera");
    expect(text).toContain("2026-10-19");
    expect(text).toContain("9:05am");
    expect(text).toContain("1:00pm");
    expect(text).toContain(`${alphaName}, ${betaName}`);
    const assigned = [
      "Mobility walk (Daily)",
      "SHOWER given",
      "Foot moisturizer",
      "Hair brush",
      "Grooming help",
      "Lisinopril (10 mg, With breakfast)",
      "Breakfast (Low sodium)",
      "Morning wash (Daily)",
    ];
    const lines = text.split("\n");
    const positions = assigned.map((label) => lines.findIndex((line) => line.includes(label)));
    expect(positions.every((index) => index >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
    for (const label of [
      "Personal care",
      "Shower given",
      "Medication given / reminder provided",
      "Assistance with other activities",
      "Combing hair",
      "Assistance with brushing teeth",
      "Moisturizer applied to skin",
      "Foot care / moisturizer applied to feet",
    ]) {
      expect(text).not.toContain(label);
    }
    expect(text).toContain("Please check each task that was completed during the visit.");
    expect(text).toContain("Senoria Seniors | CDHCI Client Service Record | Confidential Client Record");
    expect(text).not.toContain("Caregiver visit report");
    expect(text).not.toContain("Hours used");

    const title = pdfOps(pdf.body).find((op) => op.text === "SENORIA SENIORS");
    expect(title).toMatchObject({ x: 221.985, y: 747, size: 18 });
    const subtitle = pdfOps(pdf.body).find((op) => op.text === "Health & Living Inc.");
    expect(subtitle).toMatchObject({ y: 724, size: 12 });
    const checks = pdfOps(pdf.body).filter((op) => op.text === "4" && op.size === 12);
    expect(checks).toHaveLength(5);

    const corrected = await request(app)
      .post(`/api/v1/admin/reports/visits/${visit.id}/times`)
      .set(auth(token))
      .send({
        checkInAt: "2026-10-19T15:00:00.000Z",
        completedAt: "2026-10-20T06:30:00.000Z",
        reason: "Family confirmed the earlier start",
      });
    expect(corrected.status).toBe(200);
    const next = await request(app).get(`/api/v1/appointments/${appointment.id}/client-service-record`).set(auth(token));
    const nextText = pdfText(next.body);
    expect(nextText).toContain("8:00am");
    expect(nextText).toContain("11:30pm");
    expect(nextText).toContain("2026-10-19");
    expect(nextText).not.toContain("9:05am");
    const auckland = await request(app)
      .get(`/api/v1/appointments/${appointment.id}/client-service-record`)
      .set(auth(token))
      .set("X-Timezone", "Pacific/Auckland");
    const aucklandText = pdfText(auckland.body);
    expect(aucklandText).toContain("2026-10-20");
    expect(aucklandText).toContain("7:30pm");
  });

  it("uses the scheduled clock and appointment type when the visit has no actual times or services", async () => {
    const { token } = await adminToken();
    const caregiver = await createUser({ email: "caregiver@example.com", firstName: "Alex", lastName: "Rivera" });
    const client = await createClientFor(caregiver.id, { firstName: "Margaret", lastName: "Chen" });
    const appointment = await createAppointment({
      clientId: client.id,
      caregiverId: caregiver.id,
      scheduledDate: "2026-10-19",
      appointmentStatus: "completed",
      appointmentType: "regular_visit",
    });
    await prisma.appointmentDailyVisit.create({
      data: {
        id: randomUUID(),
        appointmentId: appointment.id,
        serviceDate,
        dailyVisitStatus: "completed",
        completed: true,
        active: false,
      },
    });

    const pdf = await request(app).get(`/api/v1/appointments/${appointment.id}/client-service-record`).set(auth(token));
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-disposition"]).toBe('attachment; filename="client-service-record-Chen-2026-10-19.pdf"');
    const text = pdfText(pdf.body);
    expect(text).toContain("9:00am");
    expect(text).toContain("10:30am");
    expect(text).toContain("Regular Visit");
    expect(text).toContain("2026-10-19");
    expect(pdfOps(pdf.body).filter((op) => op.text === "4" && op.size === 12)).toHaveLength(0);
  });

  it("uses the latest completed day when the appointment spans more than one day", async () => {
    const { token } = await adminToken();
    const caregiver = await createUser({ email: "caregiver@example.com", firstName: "Alex", lastName: "Rivera" });
    const client = await createClientFor(caregiver.id, { firstName: "Margaret", lastName: "Chen" });
    const span = await createAppointment({
      clientId: client.id,
      caregiverId: caregiver.id,
      scheduledDate: "2026-10-18",
      endDate: "2026-10-19",
      appointmentStatus: "completed",
      appointmentType: "companionship",
    });
    await prisma.appointmentDailyVisit.createMany({
      data: [
        {
          id: randomUUID(),
          appointmentId: span.id,
          serviceDate: new Date("2026-10-18T00:00:00.000Z"),
          dailyVisitStatus: "completed",
          completed: true,
          active: false,
          checkInAt: new Date("2026-10-18T16:00:00.000Z"),
          checkOutAt: new Date("2026-10-18T17:00:00.000Z"),
        },
        {
          id: randomUUID(),
          appointmentId: span.id,
          serviceDate,
          dailyVisitStatus: "completed",
          completed: true,
          active: false,
          checkInAt: new Date("2026-10-19T17:30:00.000Z"),
          checkOutAt: new Date("2026-10-19T21:00:00.000Z"),
        },
      ],
    });

    const report = await request(app)
      .get("/api/v1/admin/reports/visits?period=custom&from=2026-10-18&to=2026-10-19&status=all")
      .set(auth(token));
    const spanRows = report.body.data.data.filter((row: { appointmentId: string }) => row.appointmentId === span.id);
    expect(spanRows).toHaveLength(2);
    expect(spanRows.every((row: { clientServiceRecordAvailable: boolean }) => row.clientServiceRecordAvailable)).toBe(
      true,
    );

    const pdf = await request(app).get(`/api/v1/appointments/${span.id}/client-service-record`).set(auth(token));
    expect(pdf.headers["content-disposition"]).toBe('attachment; filename="client-service-record-Chen-2026-10-19.pdf"');
    const text = pdfText(pdf.body);
    expect(text).toContain("10:30am");
    expect(text).toContain("2:00pm");
    expect(text).toContain("Companionship");
    expect(text).not.toContain("9:00am");
  });
});
