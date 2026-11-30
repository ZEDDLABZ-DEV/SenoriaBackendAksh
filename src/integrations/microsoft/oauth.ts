import jwt from "jsonwebtoken";
import { config, microsoftCalendarSettings } from "../../config";
import { logWarn } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { microsoftAccountEmail } from "../outlook/client";
import { outlookTransport, readOutlookJson } from "../outlook/http";
import { decryptSecret, encryptSecret } from "./secret";

const SCOPES = "offline_access https://graph.microsoft.com/Calendars.ReadWrite https://graph.microsoft.com/User.Read";

/** Work, school, and personal Microsoft accounts. The shared mailbox still uses the tenant id. */
const MICROSOFT_ACCOUNT_AUTHORITY = "common";

export class MicrosoftCalendarNotConnected extends Error {
  constructor() {
    super("Microsoft calendar is not connected");
  }
}

export type MicrosoftCalendarStatus = {
  enabled: boolean;
  configured: boolean;
  connected: boolean;
  accountEmail: string | null;
};

export type MicrosoftConnectLink =
  | { url: string }
  | { url: null; reason: "microsoft_calendar_not_configured" };

type TokenResponse = {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
};

type CachedToken = {
  accessToken: string;
  refreshAt: number;
  refreshToken: string;
};

const cache = new Map<string, CachedToken>();
let warned = false;

export function resetMicrosoftAuthCache(): void {
  cache.clear();
  warned = false;
}

export function isMicrosoftCalendarEnabled(): boolean {
  return microsoftCalendarSettings().enabled;
}

export async function microsoftCalendarStatus(userId: string): Promise<MicrosoftCalendarStatus> {
  const settings = microsoftCalendarSettings();
  if (settings.flagEnabled && !settings.configured) {
    if (!warned) {
      warned = true;
      logWarn("integration enabled flag is set but credentials are missing; treating integration as disabled", {
        integration: "microsoftCalendar",
      });
    }
  } else {
    warned = false;
  }
  const row = await prisma.microsoftCalendarConnection.findUnique({
    where: { userId },
    select: { accountEmail: true },
  });
  return {
    enabled: settings.enabled,
    configured: settings.configured,
    connected: Boolean(row),
    accountEmail: row?.accountEmail ?? null,
  };
}

export function microsoftConnectLink(userId: string): MicrosoftConnectLink {
  const settings = microsoftCalendarSettings();
  if (!settings.enabled) {
    return { url: null, reason: "microsoft_calendar_not_configured" };
  }
  const state = jwt.sign({ purpose: "microsoft-calendar" }, config.jwtSecret, {
    subject: userId,
    expiresIn: 600,
    algorithm: "HS256",
  });
  const url = new URL(`https://login.microsoftonline.com/${MICROSOFT_ACCOUNT_AUTHORITY}/oauth2/v2.0/authorize`);
  url.searchParams.set("client_id", settings.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", settings.redirectUri);
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", SCOPES);
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "select_account");
  return { url: url.toString() };
}

/** Browser return URL after Microsoft redirects to the API. Tokens are not included. */
export async function finishMicrosoftConnect(query: {
  code?: string;
  state?: string;
  error?: string;
}): Promise<string> {
  const back = portalReturnUrl();
  if (query.error || !query.code || !query.state) {
    return withResult(back, "denied");
  }
  try {
    const userId = verifyState(query.state);
    await requireCalendarUser(userId);
    const tokens = await exchangeCode(query.code);
    if (!tokens.refreshToken) {
      throw new Error("Outlook token response did not include a refresh token");
    }
    const accountEmail = await microsoftAccountEmail(tokens.accessToken);
    await prisma.microsoftCalendarConnection.upsert({
      where: { userId },
      create: {
        userId,
        refreshToken: encryptSecret(tokens.refreshToken),
        accountEmail,
      },
      update: {
        refreshToken: encryptSecret(tokens.refreshToken),
        accountEmail,
        syncError: null,
      },
    });
    remember(userId, tokens.refreshToken, tokens.accessToken, tokens.expiresIn);
    return withResult(back, "connected");
  } catch {
    return withResult(back, "error");
  }
}

export async function disconnectMicrosoftCalendar(userId: string): Promise<{ connected: false }> {
  cache.delete(userId);
  await prisma.microsoftCalendarConnection.deleteMany({ where: { userId } });
  return { connected: false };
}

export async function microsoftAccessToken(userId: string, nowMs = Date.now()): Promise<string> {
  const row = await prisma.microsoftCalendarConnection.findUnique({ where: { userId } });
  if (!row) {
    throw new MicrosoftCalendarNotConnected();
  }
  const refreshToken = decryptSecret(row.refreshToken);
  const cached = cache.get(userId);
  if (cached && cached.refreshToken === refreshToken && cached.refreshAt > nowMs) {
    return cached.accessToken;
  }
  const tokens = await refreshAccessToken(refreshToken);
  const nextRefresh = tokens.refreshToken ?? refreshToken;
  if (tokens.refreshToken && tokens.refreshToken !== refreshToken) {
    await prisma.microsoftCalendarConnection.update({
      where: { userId },
      data: { refreshToken: encryptSecret(tokens.refreshToken), syncError: null },
    });
  }
  remember(userId, nextRefresh, tokens.accessToken, tokens.expiresIn, nowMs);
  return tokens.accessToken;
}

export function portalReturnUrl(): string | null {
  const settings = microsoftCalendarSettings();
  if (settings.successUrl) {
    return settings.successUrl;
  }
  const origin = config.corsOrigins[0];
  if (!origin) {
    return null;
  }
  return `${origin.replace(/\/$/, "")}/settings/calendar`;
}

function remember(userId: string, refreshToken: string, accessToken: string, expiresIn: number, nowMs = Date.now()): void {
  const seconds = expiresIn > 0 ? expiresIn : 3600;
  cache.set(userId, {
    accessToken,
    refreshToken,
    refreshAt: nowMs + Math.max(1_000, seconds * 1000 - 60_000),
  });
}

function verifyState(state: string): string {
  const payload = jwt.verify(state, config.jwtSecret, { algorithms: ["HS256"] });
  if (typeof payload === "string" || payload.purpose !== "microsoft-calendar" || typeof payload.sub !== "string") {
    throw new Error("Outlook state is not valid");
  }
  return payload.sub;
}

async function requireCalendarUser(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { status: true, role: true } });
  if (!user || user.status !== "active" || (user.role !== "ADMIN" && user.role !== "SALES")) {
    throw new Error("Outlook state is not valid");
  }
}

async function exchangeCode(code: string): Promise<TokenResponse> {
  const settings = microsoftCalendarSettings();
  return requestToken({
    grant_type: "authorization_code",
    client_id: settings.clientId,
    client_secret: settings.clientSecret,
    code,
    redirect_uri: settings.redirectUri,
    scope: SCOPES,
  });
}

async function refreshAccessToken(refreshToken: string): Promise<TokenResponse> {
  const settings = microsoftCalendarSettings();
  return requestToken({
    grant_type: "refresh_token",
    client_id: settings.clientId,
    client_secret: settings.clientSecret,
    refresh_token: refreshToken,
    scope: SCOPES,
  });
}

async function requestToken(fields: Record<string, string>): Promise<TokenResponse> {
  const response = await outlookTransport(`https://login.microsoftonline.com/${MICROSOFT_ACCOUNT_AUTHORITY}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(fields).toString(),
  });
  const payload = await readOutlookJson(response);
  if (!response.ok) {
    throw new Error(`Outlook request failed with status ${response.status}`);
  }
  const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const accessToken = record.access_token;
  const refreshToken = record.refresh_token;
  const expiresIn = record.expires_in;
  if (typeof accessToken !== "string" || accessToken.trim() === "") {
    throw new Error("Outlook token response did not include an access token");
  }
  return {
    accessToken,
    refreshToken: typeof refreshToken === "string" && refreshToken.trim() !== "" ? refreshToken : null,
    expiresIn: typeof expiresIn === "number" && expiresIn > 0 ? expiresIn : 3600,
  };
}

function withResult(back: string | null, result: "connected" | "denied" | "error"): string {
  if (!back) {
    return `text:${result}`;
  }
  const url = new URL(back);
  url.searchParams.set("microsoft", result);
  return url.toString();
}
