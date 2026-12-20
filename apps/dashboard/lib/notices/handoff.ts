import "server-only";
import type { NoticeConfig } from "@crumb/db";
import { open } from "@/lib/crypto-at-rest";
import { BRAZE_BATCH, SFMC_BATCH, brazeBody, chunk, sfmcBody, type HandoffNotice, type HandoffPerson } from "./core";

// Hands people to Braze or Marketing Cloud. Each returns, per person, whether
// the tool took them. A whole-batch failure marks the batch failed with the
// tool's answer; the notice keeps going with the next batch.
//
// Tested only against local stand-ins of both APIs (tests/unit/notices.test.ts
// mocks fetch). CRUMB_HANDOFF_TEST_ORIGIN points both at a local stand-in
// server outside production; it is ignored in production builds.

export type HandoffResult = { ok: string[]; failed: Array<{ email: string; error: string }> };

const testOrigin = () =>
  process.env.NODE_ENV !== "production" ? process.env.CRUMB_HANDOFF_TEST_ORIGIN?.trim() || null : null;

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
}

async function errorText(r: Response): Promise<string> {
  const t = await r.text().catch(() => "");
  return `${r.status} ${t.slice(0, 160)}`.trim();
}

export async function brazeHandoff(
  cfg: NonNullable<NoticeConfig["braze"]>, n: HandoffNotice, people: HandoffPerson[], now = new Date(),
): Promise<HandoffResult> {
  const base = testOrigin() ? `${testOrigin()}/braze` : cfg.restUrl;
  const key = open(cfg.apiKey);
  const out: HandoffResult = { ok: [], failed: [] };
  for (const batch of chunk(people, BRAZE_BATCH)) {
    try {
      const r = await post(`${base}/users/track`, { authorization: `Bearer ${key}` }, brazeBody(cfg.eventName, n, batch, now));
      if (r.ok) out.ok.push(...batch.map(p => p.email));
      else {
        const e = await errorText(r);
        out.failed.push(...batch.map(p => ({ email: p.email, error: `Braze ${e}` })));
      }
    } catch (err) {
      out.failed.push(...batch.map(p => ({ email: p.email, error: `Braze ${(err as Error).message}` })));
    }
  }
  return out;
}

// Server-to-server OAuth (client credentials) for an installed package.
// https://developer.salesforce.com/docs/marketing/marketing-cloud/guide/access-token-s2s.html
async function sfmcToken(cfg: NonNullable<NoticeConfig["sfmc"]>): Promise<{ token: string; rest: string }> {
  const t = testOrigin();
  const authBase = t ? `${t}/sfmc-auth` : `https://${cfg.subdomain}.auth.marketingcloudapis.com`;
  const r = await post(`${authBase}/v2/token`, {}, {
    grant_type: "client_credentials",
    client_id: cfg.clientId,
    client_secret: open(cfg.clientSecret),
    ...(cfg.accountId ? { account_id: cfg.accountId } : {}),
  });
  if (!r.ok) throw new Error(`token ${await errorText(r)}`);
  const j = await r.json() as { access_token?: string; rest_instance_url?: string };
  if (!j.access_token) throw new Error("token missing");
  // The token answer names the tenant's REST host; take it only when it is one.
  let rest = `https://${cfg.subdomain}.rest.marketingcloudapis.com`;
  try {
    const u = j.rest_instance_url ? new URL(j.rest_instance_url) : null;
    if (u && u.protocol === "https:" && u.hostname.endsWith(".rest.marketingcloudapis.com")) rest = `https://${u.hostname}`;
  } catch { /* keep the default */ }
  if (t) rest = `${t}/sfmc-rest`;
  return { token: j.access_token, rest };
}

export async function sfmcHandoff(
  cfg: NonNullable<NoticeConfig["sfmc"]>, n: HandoffNotice, people: HandoffPerson[],
): Promise<HandoffResult> {
  const out: HandoffResult = { ok: [], failed: [] };
  let auth: { token: string; rest: string };
  try {
    auth = await sfmcToken(cfg);
  } catch (err) {
    out.failed.push(...people.map(p => ({ email: p.email, error: `Marketing Cloud ${(err as Error).message}` })));
    return out;
  }
  for (const batch of chunk(people, SFMC_BATCH)) {
    try {
      const r = await post(`${auth.rest}/interaction/v1/async/events`, { authorization: `Bearer ${auth.token}` }, sfmcBody(cfg.eventKey, n, batch));
      if (!r.ok) {
        const e = await errorText(r);
        out.failed.push(...batch.map(p => ({ email: p.email, error: `Marketing Cloud ${e}` })));
        continue;
      }
      // Members the journey refused come back with an errorcode.
      const j = await r.json().catch(() => ({})) as { members?: Array<{ contactKey?: string; errorcode?: unknown; message?: string }> };
      const bad = new Map((j.members ?? []).filter(m => m.errorcode != null && m.contactKey).map(m => [m.contactKey!.toLowerCase(), m.message ?? String(m.errorcode)]));
      for (const p of batch) {
        const e = bad.get(p.email.toLowerCase());
        if (e) out.failed.push({ email: p.email, error: `Marketing Cloud ${e}` });
        else out.ok.push(p.email);
      }
    } catch (err) {
      out.failed.push(...batch.map(p => ({ email: p.email, error: `Marketing Cloud ${(err as Error).message}` })));
    }
  }
  return out;
}
