import "server-only";
import { eq } from "drizzle-orm";
import { db, integrationConnections } from "@crumb/db";
import { open, seal } from "@/lib/crypto-at-rest";
import { signState } from "../state";
import { FeedbackSyncError, LOOKBACK_CHOICES, readConfig, vendorFetch, vendorSubdomain, type FeedbackAdapter } from "./types";

// "Sign in with Zendesk": OAuth 2.0 authorization code flow with Crumb's own
// client. Replaces the API token form, since Zendesk ends API tokens on April
// 30, 2027 and existing accounts can't make new ones.
//   https://developer.zendesk.com/api-reference/ticketing/oauth/grant_type_tokens/
// Every Zendesk account has its own host, so the subdomain is asked first and
// rides in the signed state, with how far back the first sync reads.

// The ticket export needs tickets:read, its sideloaded requesters users:read.
const SCOPES = "tickets:read users:read";
// Zendesk's longest lifetimes: 48 hours and 90 days (defaults: 30 minutes and
// 30 days). A connection that rests longer than the second must sign in again.
const LIFETIMES = { expires_in: 172_800, refresh_token_expires_in: 7_776_000 };
// Refreshed ahead of the end, so a token outlasts the run that starts with it.
const REFRESH_AHEAD_MS = 30 * 60_000;

const clientId = () => process.env.ZENDESK_CLIENT_ID?.trim() || null;
const clientSecret = () => process.env.ZENDESK_CLIENT_SECRET?.trim() || null;

export const zendeskSignInReady = () => !!clientId() && !!clientSecret();
export const zendeskRedirectOverride = () => process.env.ZENDESK_REDIRECT_URL?.trim() || null;

/** Zendesk asks Marketplace apps to name themselves on every API request. */
export function marketplaceHeaders(): Record<string, string> {
  const name = process.env.ZENDESK_MARKETPLACE_NAME?.trim();
  const org = process.env.ZENDESK_MARKETPLACE_ORG_ID?.trim();
  const app = process.env.ZENDESK_MARKETPLACE_APP_ID?.trim();
  if (!name || !org || !app) return {};
  return {
    "X-Zendesk-Marketplace-Name": name,
    "X-Zendesk-Marketplace-Organization-Id": org,
    "X-Zendesk-Marketplace-App-Id": app,
  };
}

export function zendeskAuthUrl(workspaceId: string, sub: string, days: number, redirectUrl: string): string {
  const url = new URL(`https://${sub}.zendesk.com/oauth/authorizations/new`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId()!,
    redirect_uri: redirectUrl,
    scope: SCOPES,
    state: signState("zendesk", workspaceId, `${sub}_${days}`),
  }).toString();
  return url.toString();
}

/** What the state carried through Zendesk, or null when it isn't ours. */
export function readZendeskState(data: string | undefined): { sub: string; days: number } | null {
  const [rawSub, rawDays] = (data ?? "").split("_");
  const sub = vendorSubdomain(rawSub);
  const days = LOOKBACK_CHOICES.find(d => String(d) === rawDays);
  return sub && days !== undefined ? { sub, days } : null;
}

export type ZendeskTokens = { accessToken: string; refreshToken: string; expiresAt: Date };

async function requestTokens(sub: string, grant: Record<string, string>): Promise<ZendeskTokens> {
  let resp: Response;
  try {
    resp = await fetch(`https://${sub}.zendesk.com/oauth/tokens`, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ ...grant, client_id: clientId(), client_secret: clientSecret(), scope: SCOPES, ...LIFETIMES }),
    });
  } catch (err) {
    throw new FeedbackSyncError("transient", String(err));
  }
  const body = (await resp.json().catch(() => null)) as
    | { access_token?: string; refresh_token?: string; expires_in?: number; error?: unknown } | null;
  if (!resp.ok) {
    // Only a refused grant needs the admin. Anything else (an outage, or
    // Crumb's own client settings) is tried again.
    const code = typeof body?.error === "string" ? body.error : "";
    throw new FeedbackSyncError(code === "invalid_grant" ? "auth" : "transient", `zendesk token: HTTP ${resp.status} ${code.slice(0, 80)}`, resp.status);
  }
  if (!body?.access_token || !body.refresh_token) throw new FeedbackSyncError("transient", "zendesk token: incomplete answer");
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: new Date(Date.now() + (body.expires_in ?? 1_800) * 1000),
  };
}

export const exchangeZendeskCode = (sub: string, code: string, redirectUrl: string) =>
  requestTokens(sub, { grant_type: "authorization_code", code, redirect_uri: redirectUrl });

/**
 * The ticket export answers only admins, so a sign-in by anyone else is caught
 * here and not on the first sync.
 */
export async function isZendeskAdmin(sub: string, accessToken: string): Promise<boolean> {
  const resp = await vendorFetch(`https://${sub}.zendesk.com/api/v2/users/me.json`, {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json", ...marketplaceHeaders() },
  });
  return ((await resp.json()) as { user?: { role?: string } }).user?.role === "admin";
}

// Called once per run, by the run that holds the connection's claim: using a
// refresh token ends the old pair, so two runs must never refresh together.
// The new pair is saved before anything uses it.
export const refreshZendesk: NonNullable<FeedbackAdapter["refresh"]> = async conn => {
  const cfg = readConfig(conn);
  if (!cfg.oauth) return conn;
  if (conn.tokenExpiresAt && conn.tokenExpiresAt.getTime() - Date.now() > REFRESH_AHEAD_MS) return conn;
  const sub = vendorSubdomain(cfg.subdomain);
  if (!sub || !conn.refreshToken) throw new FeedbackSyncError("auth", "zendesk: nothing to refresh with");
  const t = await requestTokens(sub, { grant_type: "refresh_token", refresh_token: open(conn.refreshToken) });
  const next = { accessToken: seal(t.accessToken), refreshToken: seal(t.refreshToken), tokenExpiresAt: t.expiresAt };
  await db.update(integrationConnections).set(next).where(eq(integrationConnections.id, conn.id));
  return { ...conn, ...next };
};
