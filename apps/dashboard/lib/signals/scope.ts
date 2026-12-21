// What the Signals pages show, from the URL. Pure, shared by server pages and
// client toolbars.

export const RANGES = [
  { key: "7d", label: "Last 7 days", days: 7 },
  { key: "30d", label: "Last 30 days", days: 30 },
  { key: "90d", label: "Last 90 days", days: 90 },
  { key: "1y", label: "Last 12 months", days: 365 },
] as const;

export type SignalScope = {
  t: (typeof RANGES)[number]["key"];
  days: number;
  kind: string | null;
  channel: "production" | "beta" | "all";
  platform: string | null;
  version: string | null;
  rating: "1" | "2" | "3" | "4" | "5" | "low" | null;
  lang: string | null;
  q: string | null;
  /** A topic id (with its sub-topics), or "none" for signals in no topic. */
  topic: string | null;
  sort: "new" | "low";
};

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || null;

export function parseSignalScope(p: Params): SignalScope {
  const r = RANGES.find(x => x.key === one(p.t)) ?? RANGES[1];
  const ch = one(p.channel);
  const rating = one(p.rating);
  return {
    t: r.key, days: r.days,
    kind: one(p.kind)?.slice(0, 16) ?? null,
    channel: ch === "beta" || ch === "all" ? ch : "production",
    platform: one(p.platform)?.slice(0, 12) ?? null,
    version: one(p.version)?.slice(0, 40) ?? null,
    rating: rating && ["1", "2", "3", "4", "5", "low"].includes(rating) ? (rating as SignalScope["rating"]) : null,
    lang: one(p.lang)?.slice(0, 8) ?? null,
    q: one(p.q)?.slice(0, 100) ?? null,
    topic: (() => { const v = one(p.topic); return v === "none" || (v && /^[0-9a-f-]{36}$/i.test(v)) ? v : null; })(),
    sort: one(p.sort) === "low" ? "low" : "new",
  };
}

export type ScopePatch = Partial<Record<Exclude<keyof SignalScope, "days">, string | null>>;

export function signalQuery(s: SignalScope, patch: ScopePatch = {}): string {
  const m = { t: s.t, kind: s.kind, channel: s.channel, platform: s.platform, version: s.version, rating: s.rating, lang: s.lang, q: s.q, topic: s.topic, sort: s.sort, ...patch };
  const u = new URLSearchParams();
  if (m.t && m.t !== "30d") u.set("t", m.t);
  if (m.channel && m.channel !== "production") u.set("channel", m.channel);
  for (const k of ["kind", "platform", "version", "rating", "lang", "q", "topic"] as const) if (m[k]) u.set(k, m[k]!);
  if (m.sort && m.sort !== "new") u.set("sort", m.sort);
  const q = u.toString();
  return q ? `?${q}` : "";
}

export const SORTS = [
  { value: "new", label: "Newest" },
  { value: "low", label: "Lowest rated" },
];

export const CHANNELS = [
  { value: "production", label: "Released apps" },
  { value: "beta", label: "Beta only" },
  { value: "all", label: "Released and beta" },
];

export const RATINGS = [
  { value: "low", label: "1 or 2 stars" },
  { value: "1", label: "1 star" }, { value: "2", label: "2 stars" }, { value: "3", label: "3 stars" },
  { value: "4", label: "4 stars" }, { value: "5", label: "5 stars" },
];

export const PLATFORM_LABEL: Record<string, string> = { ios: "iOS", android: "Android", web: "Web", other: "Other" };

const LANG_NAMES = typeof Intl !== "undefined" && "DisplayNames" in Intl ? new Intl.DisplayNames(["en"], { type: "language" }) : null;
export function langLabel(code: string): string {
  try { return LANG_NAMES?.of(code) ?? code; } catch { return code; }
}
