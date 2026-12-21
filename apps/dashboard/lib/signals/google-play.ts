import "server-only";
import { sign } from "node:crypto";
import type { SignalAdapter, SignalPage, SignalRecord, SourceCreds } from "./types";
import { FeedbackSyncError, apiUrl, getJson, sameHost } from "./http";
import { vendorFetch } from "@/lib/integrations/feedback/types";

// Google Play Developer API, reviews.list.
//   GET androidpublisher/v3/applications/{packageName}/reviews
// Google's own limits: only reviews "created or modified within the last week",
// only production versions, and only reviews with a comment; 200 GET requests
// an hour per app. So this source must run at least daily, and history before
// the connection is out of reach (upload a Play Console CSV export for that).
// Auth: a service account JSON (the sealed secret) with "Reply to reviews"
// permission in Play Console, exchanged for an access token.
// Cursor: the newest lastModified stored, ISO. Tested on a local stand-in only.

const BASE = "https://androidpublisher.googleapis.com";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const MAX_PAGES = 50;

type ServiceAccount = { client_email?: string; private_key?: string };

function account(src: SourceCreds): { pkg: string; sa: Required<ServiceAccount> } {
  const pkg = src.config.packageName?.trim() ?? "";
  if (!/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/.test(pkg) || !src.secret) {
    throw new FeedbackSyncError("config", "Google Play needs the package name (com.acme.app) and a service account key.");
  }
  let sa: ServiceAccount;
  try { sa = JSON.parse(src.secret) as ServiceAccount; } catch { throw new FeedbackSyncError("config", "The service account key is not JSON."); }
  if (!sa.client_email || !sa.private_key) throw new FeedbackSyncError("config", "The service account key has no client_email or private_key.");
  return { pkg, sa: { client_email: sa.client_email, private_key: sa.private_key } };
}

async function accessToken(sa: Required<ServiceAccount>): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const tokenUrl = apiUrl(TOKEN_URL);
  const b = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${b({ alg: "RS256", typ: "JWT" })}.${b({ iss: sa.client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })}`;
  let sig: string;
  try { sig = sign("sha256", Buffer.from(unsigned), sa.private_key).toString("base64url"); }
  catch { throw new FeedbackSyncError("config", "The service account private key could not be read."); }
  const r = await vendorFetch(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }),
  });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string };
  if (!j.access_token) throw new FeedbackSyncError("auth", "Google returned no access token.");
  return j.access_token;
}

type UserComment = {
  text?: string; lastModified?: { seconds?: string }; starRating?: number; reviewerLanguage?: string;
  device?: string; androidOsVersion?: number; appVersionName?: string;
  deviceMetadata?: { productName?: string; manufacturer?: string };
};
type Review = { reviewId: string; authorName?: string; comments?: Array<{ userComment?: UserComment }> };
type ReviewsResponse = { reviews?: Review[]; tokenPagination?: { nextPageToken?: string } };

export function playRecord(rv: Review, pkg: string): SignalRecord | null {
  const c = rv.comments?.find(x => x.userComment)?.userComment;
  const secs = Number(c?.lastModified?.seconds);
  if (!c?.text?.trim() || !secs) return null;
  const model = [c.deviceMetadata?.manufacturer, c.deviceMetadata?.productName].filter(Boolean).join(" ") || c.device || null;
  return {
    externalId: rv.reviewId, body: c.text.trim(), rating: c.starRating ?? null, author: rv.authorName ?? null,
    occurredAt: new Date(secs * 1000), platform: "android", channel: "production",
    appVersion: c.appVersionName ?? null, osVersion: c.androidOsVersion ? `Android API ${c.androidOsVersion}` : null,
    device: model, lang: c.reviewerLanguage ? c.reviewerLanguage.split(/[-_]/)[0] : null,
    url: `https://play.google.com/console/developers/app/reviews?packageName=${encodeURIComponent(pkg)}`,
  };
}

export const googleplay: SignalAdapter = {
  kind: "googleplay",
  async listSince(src): Promise<SignalPage> {
    const { pkg, sa } = account(src);
    const headers = { authorization: `Bearer ${await accessToken(sa)}` };
    const since = src.cursor ? Date.parse(src.cursor) || 0 : 0;
    const first = apiUrl(`${BASE}/androidpublisher/v3/applications/${encodeURIComponent(pkg)}/reviews`);
    first.searchParams.set("maxResults", "100");
    const records: SignalRecord[] = [];
    let url: URL | null = first;
    for (let i = 0; url && i < MAX_PAGES; i++) {
      const page: ReviewsResponse = await getJson<ReviewsResponse>(url, headers);
      for (const rv of page.reviews ?? []) {
        const r = playRecord(rv, pkg);
        if (r && r.occurredAt.getTime() > since) records.push(r);
      }
      const tok = page.tokenPagination?.nextPageToken;
      if (!tok) break;
      const next = new URL(first); next.searchParams.set("token", tok);
      url = sameHost(next.toString(), first);
    }
    const t = Math.max(since, ...records.map(r => r.occurredAt.getTime()));
    return { records, nextCursor: t > 0 ? new Date(t).toISOString() : src.cursor, done: true };
  },
};
