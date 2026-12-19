// The product map's date range: which requests count, by when their status
// last changed. Pure, so it is unit-tested without a database. Dates are UTC.

export type RangeKey = "lq" | "3m" | "6m" | "12m" | "all" | "custom";
export const RANGES: Array<{ key: Exclude<RangeKey, "custom">; label: string }> = [
  { key: "lq", label: "Last quarter" },
  { key: "3m", label: "3 months" },
  { key: "6m", label: "6 months" },
  { key: "12m", label: "12 months" },
  { key: "all", label: "All" },
];

export type Range = { key: RangeKey; since?: Date; until?: Date; from?: string; to?: string };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const day = (s: string | undefined): Date | undefined => {
  if (!s || !DAY_RE.test(s)) return undefined;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? undefined : d;
};
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Months back from `now`, clamped to the month's last day (Mar 31 − 1 month = Feb 28). */
function monthsAgo(now: Date, n: number): Date {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - n, 1));
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(now.getUTCDate(), last));
  return d;
}

/**
 * Reads ?t=lq|3m|6m|12m|all, or ?from=YYYY-MM-DD&to=YYYY-MM-DD (both days
 * included, either may be left out). No range, or a bad one, means all.
 */
export function resolveRange(sp: { t?: string; from?: string; to?: string }, now = new Date()): Range {
  const from = day(sp.from), to = day(sp.to);
  if (from || to) {
    const [a, b] = from && to && from > to ? [to, from] : [from, to];
    return {
      key: "custom",
      since: a,
      until: b ? new Date(b.getTime() + 86_400_000) : undefined,
      from: a ? iso(a) : undefined,
      to: b ? iso(b) : undefined,
    };
  }
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  switch (sp.t) {
    case "lq": {
      // The last full calendar quarter: on Dec 19, Jul 1 to Oct 1.
      const q = Math.floor(now.getUTCMonth() / 3);
      return { key: "lq", since: new Date(Date.UTC(now.getUTCFullYear(), (q - 1) * 3, 1)), until: new Date(Date.UTC(now.getUTCFullYear(), q * 3, 1)) };
    }
    case "3m": return { key: "3m", since: monthsAgo(today, 3) };
    case "6m": return { key: "6m", since: monthsAgo(today, 6) };
    case "12m": return { key: "12m", since: monthsAgo(today, 12) };
    default: return { key: "all" };
  }
}

/** "Jul 1 – Sep 30, 2026" style text for a range's days, for the picker's title. */
export function rangeText(r: Range): string | null {
  if (!r.since && !r.until) return null;
  const f = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const end = r.until ? new Date(r.until.getTime() - 86_400_000) : null;
  if (r.since && end) return `${f(r.since)} to ${f(end)}`;
  return r.since ? `Since ${f(r.since)}` : `Until ${f(end!)}`;
}
