import "server-only";
import { sign } from "node:crypto";
import type { SignalAdapter, SignalPage, SignalRecord, SourceCreds } from "./types";
import { FeedbackSyncError, apiUrl, getJson, sameHost } from "./http";

// App Store Connect API: App Store reviews and TestFlight tester feedback.
//   Reviews:   GET /v1/apps/{id}/appStoreVersions, then
//              GET /v1/appStoreVersions/{id}/customerReviews (sort=-createdDate)
//              and GET /v1/apps/{id}/customerReviews for reviews of older versions.
//   TestFlight: GET /v1/apps/{id}/betaFeedbackScreenshotSubmissions and
//              .../betaFeedbackCrashSubmissions, with the build included.
// Auth: an ES256 JWT signed with the team's .p8 key (key id + issuer id), at
// most 20 minutes long. The .p8 is the source's sealed secret.
// Cursor: the newest createdDate stored, ISO. Tested on a local stand-in only.

const BASE = "https://api.appstoreconnect.apple.com";
const PAGE = 200;
// One run's cap. Pages come newest first, so a first sync of an app with more
// reviews than this keeps the newest ones.
const MAX_RECORDS = 20_000;
const VERSIONS = 10;      // newest App Store versions read one by one

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function appleJwt(keyId: string, issuerId: string, p8: string, now = Math.floor(Date.now() / 1000)): string {
  const head = b64u(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }));
  const body = b64u(JSON.stringify({ iss: issuerId, iat: now, exp: now + 15 * 60, aud: "appstoreconnect-v1" }));
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key: p8, dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${b64u(sig)}`;
}

function auth(src: SourceCreds): { appId: string; headers: Record<string, string> } {
  const { appId, keyId, issuerId } = src.config;
  if (!appId || !/^\d{6,15}$/.test(appId) || !keyId || !issuerId || !src.secret) {
    throw new FeedbackSyncError("config", "App Store Connect needs the app's Apple ID, a key id, the issuer id and the .p8 key.");
  }
  let jwt: string;
  try { jwt = appleJwt(keyId, issuerId, src.secret); } catch { throw new FeedbackSyncError("config", "The .p8 key could not be read."); }
  return { appId, headers: { authorization: `Bearer ${jwt}` } };
}

type JsonApi<A> = {
  data?: Array<{ id: string; type: string; attributes?: A; relationships?: Record<string, { data?: { id: string; type: string } | null }> }>;
  included?: Array<{ id: string; type: string; attributes?: Record<string, unknown> }>;
  links?: { next?: string };
};

type ReviewAttrs = { rating?: number; title?: string; body?: string; reviewerNickname?: string; createdDate?: string; territory?: string };
type FeedbackAttrs = {
  createdDate?: string; comment?: string; email?: string; deviceModel?: string; osVersion?: string; locale?: string;
  appPlatform?: string; deviceFamily?: string; buildBundleId?: string;
};

// Pages newest first and stops at the cursor, so a run reads only what's new.
async function* pages<A>(first: URL, headers: Record<string, string>, since: number): AsyncGenerator<JsonApi<A>> {
  let url: URL | null = first;
  while (url) {
    const page: JsonApi<A> = await getJson<JsonApi<A>>(url, headers);
    yield page;
    const oldest = page.data?.at(-1) as { attributes?: { createdDate?: string } } | undefined;
    const t = oldest?.attributes?.createdDate ? Date.parse(oldest.attributes.createdDate) : 0;
    if (!page.links?.next || t <= since) break;
    url = sameHost(page.links.next, first);
  }
}

// Territory is ISO 3166-1 alpha-3 (USA, GBR); store it as given.
function review(id: string, a: ReviewAttrs, version: string | null): SignalRecord | null {
  if (!a.createdDate || !(a.body || a.title)) return null;
  return {
    externalId: id, title: a.title ?? null, body: a.body ?? "", rating: a.rating ?? null,
    author: a.reviewerNickname ?? null, occurredAt: new Date(a.createdDate), platform: "ios",
    appVersion: version, country: a.territory ?? null, channel: "production",
  };
}

// A new source reads the last year.
const sinceOf = (cursor: string | null) => (cursor ? Date.parse(cursor) || 0 : Date.now() - 365 * 86_400_000);
const newest = (recs: SignalRecord[], cursor: string | null): string | null => {
  const t = Math.max(sinceOf(cursor), ...recs.map(r => r.occurredAt.getTime()));
  return t > 0 ? new Date(t).toISOString() : cursor;
};

export const appstore: SignalAdapter = {
  kind: "appstore",
  async listSince(src): Promise<SignalPage> {
    const { appId, headers } = auth(src);
    const since = sinceOf(src.cursor);
    const out = new Map<string, SignalRecord>();

    const vUrl = apiUrl(`${BASE}/v1/apps/${appId}/appStoreVersions`);
    vUrl.searchParams.set("limit", "50");
    vUrl.searchParams.set("fields[appStoreVersions]", "versionString,createdDate,platform");
    const versions = (await getJson<JsonApi<{ versionString?: string; createdDate?: string }>>(vUrl, headers)).data ?? [];
    versions.sort((a, b) => Date.parse(b.attributes?.createdDate ?? "") - Date.parse(a.attributes?.createdDate ?? ""));

    for (const v of versions.slice(0, VERSIONS)) {
      const u = apiUrl(`${BASE}/v1/appStoreVersions/${encodeURIComponent(v.id)}/customerReviews`);
      u.searchParams.set("sort", "-createdDate");
      u.searchParams.set("limit", String(PAGE));
      for await (const p of pages<ReviewAttrs>(u, headers, since)) {
        for (const d of p.data ?? []) {
          const r = d.attributes && review(d.id, d.attributes, v.attributes?.versionString ?? null);
          if (r && r.occurredAt.getTime() > since) out.set(d.id, r);
        }
        if (out.size >= MAX_RECORDS) break;
      }
    }
    // Reviews of versions past the newest ten arrive without a version.
    const all = apiUrl(`${BASE}/v1/apps/${appId}/customerReviews`);
    all.searchParams.set("sort", "-createdDate");
    all.searchParams.set("limit", String(PAGE));
    for await (const p of pages<ReviewAttrs>(all, headers, since)) {
      for (const d of p.data ?? []) {
        if (out.has(d.id)) continue;
        const r = d.attributes && review(d.id, d.attributes, null);
        if (r && r.occurredAt.getTime() > since) out.set(d.id, r);
      }
      if (out.size >= MAX_RECORDS) break;
    }
    const records = [...out.values()];
    return { records, nextCursor: newest(records, src.cursor), done: out.size < MAX_RECORDS };
  },
};

export const testflight: SignalAdapter = {
  kind: "testflight",
  async listSince(src): Promise<SignalPage> {
    const { appId, headers } = auth(src);
    const since = sinceOf(src.cursor);
    const records: SignalRecord[] = [];
    for (const kind of ["betaFeedbackScreenshotSubmissions", "betaFeedbackCrashSubmissions"] as const) {
      const u = apiUrl(`${BASE}/v1/apps/${appId}/${kind}`);
      u.searchParams.set("sort", "-createdDate");
      u.searchParams.set("limit", String(PAGE));
      u.searchParams.set("include", "build");
      for await (const p of pages<FeedbackAttrs>(u, headers, since)) {
        const builds = new Map((p.included ?? []).filter(i => i.type === "builds").map(i => [i.id, i.attributes ?? {}]));
        for (const d of p.data ?? []) {
          const a = d.attributes;
          if (!a?.createdDate || !a.comment?.trim() || Date.parse(a.createdDate) <= since) continue;
          const buildId = d.relationships?.build?.data?.id;
          const build = buildId ? builds.get(buildId) : undefined;
          records.push({
            externalId: d.id, body: a.comment, occurredAt: new Date(a.createdDate), channel: "beta",
            platform: a.appPlatform === "IOS" || !a.appPlatform ? "ios" : "other",
            appVersion: typeof build?.version === "string" ? build.version : null,
            osVersion: a.osVersion ?? null, device: a.deviceModel ?? null,
            lang: a.locale ? a.locale.split(/[-_]/)[0] : null,
            meta: { crash: kind === "betaFeedbackCrashSubmissions" || undefined, family: a.deviceFamily },
          });
        }
        if (records.length >= MAX_RECORDS) break;
      }
    }
    return { records, nextCursor: newest(records, src.cursor), done: records.length < MAX_RECORDS };
  },
};
