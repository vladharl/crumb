import "server-only";
import { open } from "@/lib/crypto-at-rest";
import {
  type ConnectionCreds, type FeedbackAdapter, type FeedbackPage, type FeedbackRecord,
  FeedbackSyncError, cursorIso, vendorFetch,
} from "./types";

// Pendo: poll answers from in-app guides (free-text polls and NPS follow-ups)
// as feedback, plus account usage (pendo-usage.ts). One integration key
// (Settings > Integrations in Pendo, read access) does both.
//   Aggregation API: POST /api/v1/aggregation, header x-pendo-integration-key
//   https://engageapi.pendo.io/
// Pendo's poll events carry pollResponse: the number for rating and NPS
// polls, the text for the others. Only text becomes feedback here.

const DAY = 24 * 60 * 60 * 1000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Pendo serves each data center from its own host; the key ends in the
// region for every one but the US (".eu", ".jpn", ".us1").
export function pendoHost(key: string): string {
  const t = process.env.NODE_ENV !== "production" ? process.env.CRUMB_SUCCESS_TEST_ORIGIN?.trim() : "";
  if (t) return `${t}/pendo`;
  const region = key.trim().split(".").pop()?.toLowerCase();
  if (region === "eu") return "https://app.eu.pendo.io";
  if (region === "jpn") return "https://app.jpn.pendo.io";
  if (region === "us1") return "https://us1.app.pendo.io";
  return "https://app.pendo.io";
}

export function pendoKey(conn: ConnectionCreds): string {
  const key = conn.accessToken ? open(conn.accessToken) : null;
  if (!key) throw new FeedbackSyncError("config", "Pendo needs an integration key.");
  return key;
}

export async function aggregate<T>(key: string, pipeline: unknown[]): Promise<T[]> {
  const resp = await vendorFetch(`${pendoHost(key)}/api/v1/aggregation`, {
    method: "POST",
    headers: { "x-pendo-integration-key": key, "content-type": "application/json" },
    body: JSON.stringify({ response: { mimeType: "application/json" }, request: { pipeline } }),
  });
  const body = (await resp.json()) as { results?: T[] };
  return body.results ?? [];
}

export type PollEvent = {
  visitorId?: string | null;
  accountId?: string | null;
  pollId?: string | null;
  guideId?: string | null;
  pollResponse?: string | number | null;
  browserTime?: number | null;
};

// Poll events from `first` (ms) up to today.
export function pollEvents(key: string, first: number): Promise<PollEvent[]> {
  const days = Math.max(1, Math.ceil((Date.now() - first) / DAY) + 1);
  return aggregate<PollEvent>(key, [{ source: { pollEvents: null, timeSeries: { period: "dayRange", first, count: days } } }]);
}

// Pure: poll events after `after` → feedback records. Numbers (ratings, NPS)
// and blanks are skipped; the same answer is one record.
export function pollRecords(events: PollEvent[], after: number): FeedbackRecord[] {
  const out: FeedbackRecord[] = [];
  for (const e of events) {
    const text = typeof e.pollResponse === "string" ? e.pollResponse.trim() : "";
    if (!text || /^-?\d+(\.\d+)?$/.test(text)) continue;
    const at = typeof e.browserTime === "number" ? e.browserTime : null;
    if (at != null && at <= after) continue;
    const visitor = (e.visitorId ?? "").trim();
    out.push({
      externalId: `${e.guideId ?? ""}:${e.pollId ?? ""}:${visitor}:${at ?? ""}`,
      authorEmail: EMAIL.test(visitor) ? visitor.toLowerCase() : null,
      authorName: null,
      subject: null,
      text,
      url: e.guideId ? `https://app.pendo.io/s/guides/${encodeURIComponent(e.guideId)}/details` : null,
      occurredAt: at != null ? new Date(at) : null,
      raw: { pendoAccountId: e.accountId ?? null, pollId: e.pollId ?? null },
    });
  }
  return out.sort((a, b) => (a.occurredAt?.getTime() ?? 0) - (b.occurredAt?.getTime() ?? 0));
}

export const pendo: FeedbackAdapter = {
  provider: "pendo",
  configured: () => true,

  // One pull covers the whole window: poll answers are few next to events.
  async listSince(conn, cursor): Promise<FeedbackPage> {
    const key = pendoKey(conn);
    const after = Date.parse(cursorIso(cursor));
    const records = pollRecords(await pollEvents(key, after), after);
    const last = records.at(-1)?.occurredAt;
    return { records, nextCursor: last ? last.toISOString() : cursor ?? new Date(after).toISOString(), done: true };
  },

  async count(conn, since) {
    const key = pendoKey(conn);
    return pollRecords(await pollEvents(key, since.getTime()), since.getTime()).length;
  },
};
