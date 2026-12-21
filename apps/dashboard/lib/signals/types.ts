import type { SignalSourceConfig, SignalSourceKind } from "@crumb/db";

// One record a source returns, before it is stored as a signal. Pure: shared
// by the adapters, the bulk API and the tests.
export type SignalRecord = {
  externalId: string;
  body: string;
  title?: string | null;
  occurredAt: Date;
  channel?: "production" | "beta";
  lang?: string | null;
  rating?: number | null;
  author?: string | null;
  url?: string | null;
  platform?: "ios" | "android" | "web" | "other" | null;
  appVersion?: string | null;
  osVersion?: string | null;
  device?: string | null;
  country?: string | null;
  accountId?: string | null;
  meta?: Record<string, unknown>;
};

export type SignalPage = {
  records: SignalRecord[];
  // Where the next pull starts. null leaves the stored cursor as it is.
  nextCursor: string | null;
  done: boolean;
};

// What an adapter reads off a source: its settings and its opened secret.
export type SourceCreds = { kind: SignalSourceKind; config: SignalSourceConfig; secret: string | null; cursor: string | null };

export interface SignalAdapter {
  readonly kind: SignalSourceKind;
  listSince(src: SourceCreds): Promise<SignalPage>;
}

export const SOURCE_LABEL: Record<string, string> = {
  appstore: "App Store",
  testflight: "TestFlight",
  googleplay: "Google Play",
  reddit: "Reddit",
  x: "X",
  discourse: "Discourse",
  crumb: "Crumb requests",
  reaction: "In-app reactions",
  api: "API upload",
};

export function sourceLabel(kind: string): string {
  return SOURCE_LABEL[kind] ?? kind;
}

const clip = (s: string | null | undefined, n: number): string | null => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, n) : null;
};

// Caps and cleans a record before it is written. Returns null for one with no
// text, which says nothing to analyse.
export function normalizeRecord(r: SignalRecord): SignalRecord | null {
  const body = (r.body ?? "").trim().slice(0, 8000);
  const title = clip(r.title, 300);
  if (!body && !title) return null;
  const rating = r.rating == null ? null : Math.round(Number(r.rating));
  const at = r.occurredAt instanceof Date && !Number.isNaN(r.occurredAt.getTime()) ? r.occurredAt : new Date();
  return {
    externalId: String(r.externalId).slice(0, 300),
    body: body || title!,
    title,
    occurredAt: at,
    channel: r.channel === "beta" ? "beta" : "production",
    lang: clip(r.lang, 8)?.toLowerCase() ?? null,
    rating: rating != null && rating >= 1 && rating <= 5 ? rating : null,
    author: clip(r.author, 120),
    url: r.url && /^https:\/\//i.test(r.url) ? r.url.slice(0, 1000) : null,
    platform: r.platform ?? null,
    appVersion: clip(r.appVersion, 40),
    osVersion: clip(r.osVersion, 40),
    device: clip(r.device, 80),
    country: clip(r.country, 8)?.toUpperCase() ?? null,
    accountId: r.accountId ?? null,
    meta: r.meta ?? {},
  };
}

// Release order for version strings: 4.10.0 after 4.9.2, "4.2" before "4.2.1".
// Non-numeric parts compare as text. Pure, used by release compare.
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.\-+ ]/), pb = b.split(/[.\-+ ]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i], y = pb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x) ? Number(x) : NaN, ny = /^\d+$/.test(y) ? Number(y) : NaN;
    if (!Number.isNaN(nx) && !Number.isNaN(ny)) { if (nx !== ny) return nx - ny; continue; }
    const c = x.localeCompare(y);
    if (c) return c;
  }
  return 0;
}
