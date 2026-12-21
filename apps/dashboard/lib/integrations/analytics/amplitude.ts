import "server-only";
import { FeedbackSyncError, vendorFetch } from "@/lib/integrations/feedback/types";
import { AMPLITUDE_HOSTS, asEmail, type Region, type RemoteCohort } from "./types";

// Amplitude Behavioral Cohorts API (Growth and Enterprise add-on), Basic auth
// with the project's API key and secret key.
//   GET /api/3/cohorts                               list
//   GET /api/5/cohorts/request/:id?props=1           start a download (202, request_id)
//   GET /api/5/cohorts/request-status/:request_id    202 while running, 200 when done
//   GET /api/5/cohorts/request/:request_id/file      the members; a large one 302s to S3
//   https://amplitude.com/docs/apis/analytics/behavioral-cohorts
// Each download counts against a monthly quota (500 on Growth), so the sync
// pulls a selected cohort at most once a day. Amplitude's docs don't show the
// file's columns, so the reader takes JSON or CSV and looks for an email in
// user_id, then in an email property.

export type AmplitudeAuth = { region: Region; apiKey: string; secretKey: string };

const headers = (a: AmplitudeAuth) => ({
  authorization: `Basic ${Buffer.from(`${a.apiKey}:${a.secretKey}`).toString("base64")}`,
  accept: "application/json",
});

export async function listAmplitudeCohorts(a: AmplitudeAuth): Promise<RemoteCohort[]> {
  const resp = await vendorFetch(`${AMPLITUDE_HOSTS[a.region]}/api/3/cohorts`, { headers: headers(a) });
  const body = (await resp.json()) as { cohorts?: Array<{ id?: string; name?: string | null; size?: number | null; archived?: boolean }> };
  return (body.cohorts ?? [])
    .filter(c => c.id && !c.archived)
    .map(c => ({ id: String(c.id), name: (c.name || `Cohort ${c.id}`).slice(0, 200), size: typeof c.size === "number" ? c.size : null }));
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// The pre-signed S3 link a large cohort's file redirects to. Fetched without
// the Amplitude key, and only on an https S3 host.
export function s3Location(loc: string | null): string | null {
  if (!loc) return null;
  try {
    const u = new URL(loc);
    return u.protocol === "https:" && (u.hostname === "s3.amazonaws.com" || u.hostname.endsWith(".amazonaws.com")) ? u.toString() : null;
  } catch { return null; }
}

// Emails in a cohort file, JSON or CSV.
export function amplitudeFileEmails(text: string): { emails: Set<string>; size: number } {
  const emails = new Set<string>();
  let size = 0;
  const t = text.trim();
  if (!t) return { emails, size };
  const fromRecord = (r: Record<string, unknown>): string | null => {
    const props = (r.user_properties ?? r.properties ?? {}) as Record<string, unknown>;
    return asEmail(r.user_id) ?? asEmail(r.email) ?? asEmail(props.email) ?? asEmail(props.Email);
  };
  if (t.startsWith("[") || t.startsWith("{")) {
    const parsed = JSON.parse(t) as unknown;
    const rows = Array.isArray(parsed) ? parsed : ((parsed as { users?: unknown[]; data?: unknown[] }).users ?? (parsed as { data?: unknown[] }).data ?? []);
    for (const r of rows as Record<string, unknown>[]) {
      size++;
      const e = r && typeof r === "object" ? fromRecord(r) : null;
      if (e) emails.add(e);
    }
    return { emails, size };
  }
  const lines = t.split(/\r?\n/).filter(Boolean);
  const cells = (l: string) => l.split(",").map(c => c.trim().replace(/^"|"$/g, ""));
  const head = cells(lines[0]!).map(h => h.toLowerCase());
  const hasHeader = head.some(h => /user_id|amplitude_id|email/.test(h));
  const cols = hasHeader ? head.map((h, i) => (/^(user_id|email)$|email/.test(h) ? i : -1)).filter(i => i >= 0) : [];
  for (const line of hasHeader ? lines.slice(1) : lines) {
    size++;
    const row = cells(line);
    const pick = cols.length ? cols.map(i => row[i]) : row;
    for (const v of pick) {
      const e = asEmail(v);
      if (e) { emails.add(e); break; }
    }
  }
  return { emails, size };
}

export async function amplitudeCohortEmails(
  a: AmplitudeAuth,
  cohortId: string,
  opts: { pollMs?: number; maxPolls?: number } = {},
): Promise<{ emails: Set<string>; size: number }> {
  const host = AMPLITUDE_HOSTS[a.region];
  const start = (await (await vendorFetch(`${host}/api/5/cohorts/request/${encodeURIComponent(cohortId)}?props=1&propKeys=email`, { headers: headers(a) })).json()) as { request_id?: string };
  const req = start.request_id;
  if (!req) throw new FeedbackSyncError("config", "no request_id");
  let done = false;
  for (let i = 0; i < (opts.maxPolls ?? 60); i++) {
    const s = await vendorFetch(`${host}/api/5/cohorts/request-status/${encodeURIComponent(req)}`, { headers: headers(a) });
    if (s.status === 200) { done = true; break; }
    await sleep(opts.pollMs ?? 5000);
  }
  if (!done) throw new FeedbackSyncError("transient", "cohort download still running");
  // vendorFetch refuses redirects; a large file 302s to a one-minute S3 link.
  let resp = await fetch(`${host}/api/5/cohorts/request/${encodeURIComponent(req)}/file`, {
    headers: headers(a), redirect: "manual", signal: AbortSignal.timeout(120_000),
  });
  if (resp.status >= 300 && resp.status < 400) {
    const loc = s3Location(resp.headers.get("location"));
    if (!loc) throw new FeedbackSyncError("config", "unexpected redirect");
    resp = await fetch(loc, { redirect: "manual", signal: AbortSignal.timeout(120_000) });
  }
  if (!resp.ok) throw new FeedbackSyncError(resp.status === 401 || resp.status === 403 ? "auth" : "transient", `HTTP ${resp.status}`, resp.status);
  return amplitudeFileEmails(await resp.text());
}
