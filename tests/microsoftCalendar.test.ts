import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetMicrosoftAuthCache } from "../src/integrations/microsoft/oauth";
import { resetOutlookAuthCache } from "../src/integrations/outlook/auth";
import { setOutlookHttp, type OutlookHttp } from "../src/integrations/outlook/http";
import { resetIntegrationWarnings } from "../src/integrations/status";
import { integrationEnvKeys } from "../src/config";
import { prisma } from "../src/lib/prisma";
import { PASSWORD, auth, createUser, login, prepare, restoreClock, testApp } from "./helpers";

const app = testApp();
const savedEnv = new Map<string, string | undefined>();

type Call = { method: string; url: string; body: string; authorization: string };

let calls: Call[] = [];
let nextId = 1;

const outlookHttp: OutlookHttp = async (url, init) => {
  calls.push({
    method: init.method,
    url,
    body: init.body ?? "",
    authorization: init.headers.Authorization ?? "",
  });
  if (url.includes("/oauth2/v2.0/token")) {
    const params = new URLSearchParams(init.body ?? "");
    const refresh = params.get("refresh_token");
    const code = params.get("code");
    const access = refresh ? `access-for-${refresh}` : `access-for-${code ?? "code"}`;
    return json(200, { access_token: access, refresh_token: refresh ?? `refresh-for-${code ?? "code"}`, expires_in: 3600 });
  }
  if (url.includes("/v1.0/me?") || url.endsWith("/v1.0/me")) {
    const token = (init.headers.Authorization ?? "").replace("Bearer ", "");
    const email = token.includes("amy") ? "amy@senoria.test" : "bea@senoria.test";
    return json(200, { mail: email, userPrincipalName: email });
  }
  if (init.method === "POST" && url.endsWith("/me/events")) {
    return json(201, { id: `evt-${nextId++}` });
  }
  const match = url.match(/\/me\/events\/([^/?]+)$/);
  if (match && init.method === "PATCH") {
    return json(200, { id: decodeURIComponent(match[1]) });
  }
  if (match && init.method === "DELETE") {
    return new Response(null, { status: 204 });
  }
  return json(404, {});
};

beforeAll(() => {
  for (const key of integrationEnvKeys()) {
    savedEnv.set(key, process.env[key]);
  }
});

beforeEach(async () => {
  await prepare();
  resetIntegrationWarnings();
  resetOutlookAuthCache();
  resetMicrosoftAuthCache();
  calls = [];
  nextId = 1;
  setOutlookHttp(outlookHttp);
  for (const key of integrationEnvKeys()) {
    delete process.env[key];
  }
});

afterAll(() => {
  setOutlookHttp(null);
  resetOutlookAuthCache();
  resetMicrosoftAuthCache();
  for (const [key, value] of savedEnv) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  restoreClock();
});

function enablePersonal() {
  process.env.MICROSOFT_CALENDAR_ENABLED = "true";
  process.env.OUTLOOK_CLIENT_ID = "outlook-client";
  process.env.OUTLOOK_CLIENT_SECRET = "outlook-secret";
  process.env.OUTLOOK_TENANT_ID = "11111111-1111-4111-8111-111111111111";
  process.env.OUTLOOK_REDIRECT_URI = "https://api.senoria.test/api/v1/integrations/microsoft/callback";
  process.env.MICROSOFT_CALENDAR_SUCCESS_URL = "http://localhost:5173/settings/calendar";
}

async function tokenFor(role: "ADMIN" | "SALES", input: { email: string; firstName: string; lastName: string }) {
  const user = await createUser({ role, ...input });
  const response = await login(app, user.email, PASSWORD);
  expect(response.status).toBe(200);
  return { user, token: response.body.data.accessToken as string };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function connect(token: string, code: string) {
  const start = await request(app).get("/api/v1/integrations/microsoft/connect").set(auth(token));
  expect(start.status).toBe(200);
  const url = new URL(start.body.data.url as string);
  expect(url.origin + url.pathname).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
  const state = url.searchParams.get("state");
  expect(state).toEqual(expect.any(String));
  const callback = await request(app).get("/api/v1/integrations/microsoft/callback").query({ code, state });
  expect(callback.status).toBe(302);
  expect(callback.headers.location).toBe("http://localhost:5173/settings/calendar?microsoft=connected");
}

describe("personal microsoft calendar", () => {
  it("reports the calendar disconnected until the user consents", async () => {
    const amy = await tokenFor("SALES", { email: "amy@example.com", firstName: "Amy", lastName: "Alpha" });
    const status = await request(app).get("/api/v1/integrations/status").set(auth(amy.token));
    expect(status.body.data.microsoftCalendar).toEqual({
      enabled: false,
      configured: false,
      connected: false,
      accountEmail: null,
    });
    const connectLink = await request(app).get("/api/v1/integrations/microsoft/connect").set(auth(amy.token));
    expect(connectLink.status).toBe(200);
    expect(connectLink.body.data).toEqual({ url: null, reason: "microsoft_calendar_not_configured" });
    expect(calls).toEqual([]);
  });

  it("stores a connection and writes follow-up dates on that user's calendar", async () => {
    enablePersonal();
    const admin = await tokenFor("ADMIN", { email: "admin@example.com", firstName: "Ada", lastName: "Admin" });
    const amy = await tokenFor("SALES", { email: "amy@example.com", firstName: "Amy", lastName: "Alpha" });
    const bea = await tokenFor("SALES", { email: "bea@example.com", firstName: "Bea", lastName: "Beta" });
    await connect(amy.token, "code-amy");
    expect(calls.some((call) => call.url === "https://login.microsoftonline.com/common/oauth2/v2.0/token")).toBe(true);
    expect(calls.some((call) => call.url.includes("11111111"))).toBe(false);

    const row = await prisma.microsoftCalendarConnection.findUnique({ where: { userId: amy.user.id } });
    expect(row?.accountEmail).toBe("amy@senoria.test");
    expect(row?.refreshToken.startsWith("v1.")).toBe(true);
    expect(row?.refreshToken).not.toContain("refresh-for-code-amy");

    const status = await request(app).get("/api/v1/integrations/status").set(auth(amy.token));
    expect(status.body.data.microsoftCalendar).toEqual({
      enabled: true,
      configured: true,
      connected: true,
      accountEmail: "amy@senoria.test",
    });

    const lead = await request(app).post("/api/v1/leads").set(auth(admin.token)).send({
      firstName: "Helen",
      lastName: "Wright",
      phone: "604-555-0190",
      source: "Referral",
      ownerId: amy.user.id,
    });
    expect(lead.status).toBe(201);
    calls = [];
    const note = await request(app).post(`/api/v1/leads/${lead.body.data.id}/notes`).set(auth(amy.token)).send({
      outcome: "Connected",
      text: "Agreed to a visit",
      followUpDate: "2026-10-22",
      followUpTime: "10:00",
    });
    expect(note.status).toBe(200);
    const eventCall = calls.find((call) => call.method === "POST" && call.url.endsWith("/me/events"));
    expect(eventCall?.authorization).toBe("Bearer access-for-code-amy");
    expect(eventCall?.url).toBe("https://graph.microsoft.com/v1.0/me/events");
    const body = JSON.parse(eventCall?.body ?? "{}") as { subject: string; transactionId: string };
    expect(body.subject).toBe("Follow-up call on 2026-10-22 at 10:00");
    expect(body.transactionId).toBe(note.body.data.meetingId);
    const meeting = await prisma.salesMeeting.findUnique({ where: { id: note.body.data.meetingId } });
    expect(meeting).toMatchObject({ externalSource: "outlook", externalId: "evt-1", calendarUserId: amy.user.id });

    calls = [];
    const moved = await request(app).patch(`/api/v1/leads/${lead.body.data.id}`).set(auth(amy.token)).send({
      nextStepAt: "2026-10-23T17:00:00.000Z",
    });
    expect(moved.status).toBe(200);
    expect(calls.map((call) => call.method)).toContain("PATCH");
    expect(calls.some((call) => call.url.includes("/users/"))).toBe(false);

    calls = [];
    await connect(bea.token, "code-bea");
    calls = [];
    const assigned = await request(app)
      .post(`/api/v1/leads/${lead.body.data.id}/assign`)
      .set(auth(admin.token))
      .send({ ownerId: bea.user.id });
    expect(assigned.status).toBe(200);
    expect(calls.some((call) => call.method === "DELETE" && call.url.includes("/me/events/evt-1"))).toBe(true);
    expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/me/events"))).toBe(true);
    const after = await prisma.salesMeeting.findFirst({ where: { leadId: lead.body.data.id, deletedAt: null } });
    expect(after?.ownerId).toBe(bea.user.id);
    expect(after?.calendarUserId).toBe(bea.user.id);
    expect(after?.externalId).toBe("evt-2");

    const disconnected = await request(app).delete("/api/v1/integrations/microsoft/connection").set(auth(amy.token));
    expect(disconnected.status).toBe(200);
    expect(disconnected.body.data).toEqual({ connected: false });
    const again = await request(app).get("/api/v1/integrations/status").set(auth(amy.token));
    expect(again.body.data.microsoftCalendar.connected).toBe(false);
  });

  it("rejects a caregiver and a bad state", async () => {
    enablePersonal();
    const caregiver = await createUser({
      role: "CAREGIVER",
      email: "care@example.com",
      firstName: "Cara",
      lastName: "Care",
    });
    const session = await login(app, caregiver.email, PASSWORD);
    const denied = await request(app).get("/api/v1/integrations/microsoft/connect").set(auth(session.body.data.accessToken));
    expect(denied.status).toBe(403);
    const callback = await request(app).get("/api/v1/integrations/microsoft/callback").query({ code: "x", state: "nope" });
    expect(callback.status).toBe(302);
    expect(callback.headers.location).toBe("http://localhost:5173/settings/calendar?microsoft=error");
  });
});
