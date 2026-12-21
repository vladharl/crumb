import { createHash } from "node:crypto";
import { parseCsv } from "@/lib/csv";
import type { SignalRecord } from "./types";

// Bulk signal uploads: NDJSON, a JSON array, or CSV with a header row. Pure,
// unit-tested. Column names are matched loosely (case, spaces and punctuation
// ignored) so a Play Console review export or a survey tool's CSV works as is.

export const MAX_UPLOAD = 10_000;

const ALIASES: Record<string, keyof SignalRecord | "account"> = {
  id: "externalId", externalid: "externalId", reviewid: "externalId", responseid: "externalId",
  text: "body", body: "body", reviewtext: "body", comment: "body", feedback: "body", answer: "body", message: "body",
  title: "title", reviewtitle: "title", subject: "title",
  date: "occurredAt", occurredat: "occurredAt", createdat: "occurredAt", timestamp: "occurredAt",
  reviewsubmitdateandtime: "occurredAt", reviewlastupdatedateandtime: "occurredAt", submittedat: "occurredAt",
  rating: "rating", starrating: "rating", stars: "rating", score: "rating",
  channel: "channel", lang: "lang", language: "lang", reviewerlanguage: "lang", locale: "lang",
  author: "author", name: "author", url: "url", link: "url",
  platform: "platform", os: "platform",
  appversion: "appVersion", version: "appVersion", appversionname: "appVersion", build: "appVersion",
  osversion: "osVersion", device: "device", devicemodel: "device", country: "country", territory: "country",
  account: "account", company: "account",
};

const keyOf = (k: string) => ALIASES[k.toLowerCase().replace(/[^a-z0-9]/g, "")];
const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

export type ParsedSignals = { records: Array<SignalRecord & { account?: string }>; skipped: number; error?: string };

function toDate(v: unknown): Date | null {
  const s = str(v);
  if (!s) return null;
  if (/^\d{10,13}$/.test(s)) return new Date(s.length === 13 ? Number(s) : Number(s) * 1000);
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t);
}

function platformOf(v: string): SignalRecord["platform"] {
  const p = v.toLowerCase();
  if (/ios|iphone|ipad|apple/.test(p)) return "ios";
  if (/android|play/.test(p)) return "android";
  if (/web|browser/.test(p)) return "web";
  return p ? "other" : null;
}

export function recordFromObject(o: Record<string, unknown>): (SignalRecord & { account?: string }) | null {
  const r: Partial<SignalRecord> & { account?: string } = {};
  const meta: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    const key = keyOf(k);
    if (!key) { if (v !== "" && v != null && Object.keys(meta).length < 20) meta[k.slice(0, 40)] = typeof v === "string" ? v.slice(0, 200) : v; continue; }
    if (key === "occurredAt") { const d = toDate(v); if (d && !r.occurredAt) r.occurredAt = d; }
    else if (key === "rating") { const n = Number(str(v)); if (Number.isFinite(n) && n > 0) r.rating = n; }
    else if (key === "platform") r.platform = platformOf(str(v));
    else if (key === "channel") r.channel = /beta|test|internal|alpha/i.test(str(v)) ? "beta" : "production";
    else if (key === "meta" as never) continue;
    else if (str(v) && (r as Record<string, unknown>)[key] == null) (r as Record<string, unknown>)[key] = str(v);
  }
  if (o.meta && typeof o.meta === "object" && !Array.isArray(o.meta)) Object.assign(meta, o.meta);
  const body = (r.body ?? "").trim();
  if (!body && !r.title) return null;
  const occurredAt = r.occurredAt ?? new Date();
  // No id: the text and time name it, so the same upload twice adds nothing.
  const externalId = r.externalId || `h:${createHash("sha256").update(`${occurredAt.toISOString()}\n${r.title ?? ""}\n${body}`).digest("hex").slice(0, 32)}`;
  return { ...r, externalId, body, occurredAt, meta } as SignalRecord & { account?: string };
}

/** A CSV, a JSON array or NDJSON, as plain objects keyed by column name. */
export function parseObjects(text: string): { objects: Array<Record<string, unknown>> } | { error: string } {
  const t = text.replace(/^\uFEFF/, "").trim();
  if (!t) return { error: "Nothing to upload." };
  if (t.startsWith("[")) {
    try {
      const v = JSON.parse(t);
      if (!Array.isArray(v)) return { error: "Expected a JSON array of objects." };
      return { objects: v };
    } catch { return { error: "That JSON doesn't parse." }; }
  }
  if (t.startsWith("{")) {
    const objects: Array<Record<string, unknown>> = [];
    const lines = t.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]!.trim();
      if (!l) continue;
      try { objects.push(JSON.parse(l)); } catch { return { error: `Line ${i + 1} isn't valid JSON.` }; }
    }
    return { objects };
  }
  const rows = parseCsv(t);
  if (rows.length < 2) return { error: "A CSV needs a header row and at least one data row." };
  const head = rows[0]!.map(h => h.trim());
  return { objects: rows.slice(1).map(row => Object.fromEntries(head.map((h, c) => [h, row[c] ?? ""]))) };
}

export function parseSignalUpload(text: string): ParsedSignals {
  const parsed = parseObjects(text);
  if ("error" in parsed) return { records: [], skipped: 0, error: parsed.error };
  const { objects } = parsed;
  if (objects.length > MAX_UPLOAD) return { records: [], skipped: 0, error: `Too many records (max ${MAX_UPLOAD.toLocaleString("en-US")} per upload).` };
  const records: ParsedSignals["records"] = [];
  let skipped = 0;
  for (const o of objects) {
    const r = o && typeof o === "object" && !Array.isArray(o) ? recordFromObject(o) : null;
    if (r) records.push(r); else skipped++;
  }
  return { records, skipped };
}
