// Roadmap timeline: the quarter an initiative is aimed at and how sure the
// team is. Pure and client-safe.

import { formatDate } from "./timefmt";

export const QUARTER_RE = /^(\d{4})-Q([1-4])$/;
export const CONFIDENCE = ["high", "medium", "low"] as const;
export type Confidence = (typeof CONFIDENCE)[number];
export const CONFIDENCE_LABEL: Record<Confidence, string> = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" };

export const cleanQuarter = (v: unknown): string | null => (typeof v === "string" && QUARTER_RE.test(v) ? v : null);
export const cleanConfidence = (v: unknown): Confidence | null =>
  (CONFIDENCE as readonly string[]).includes(v as string) ? (v as Confidence) : null;

export function quarterOf(d: Date): string {
  return `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
}

// "Q1 2027".
export function quarterLabel(q: string): string {
  const m = q.match(QUARTER_RE);
  return m ? `Q${m[2]} ${m[1]}` : q;
}

export function addQuarters(q: string, n: number): string {
  const m = q.match(QUARTER_RE)!;
  const i = Number(m[1]) * 4 + Number(m[2]) - 1 + n;
  return `${Math.floor(i / 4)}-Q${(i % 4) + 1}`;
}

export const NO_TARGET = "No date yet";

/** A roadmap card's date for the team: "By 14 Feb", "Late, was 3 Dec", "Q1 2027". */
export function targetText(day: string | null, quarter: string | null, now = new Date()): { text: string; late: boolean } {
  if (day) {
    const said = formatDate(day, { now, utc: true });
    return day < now.toISOString().slice(0, 10) ? { text: `Late, was ${said}`, late: true } : { text: `By ${said}`, late: false };
  }
  if (!quarter) return { text: NO_TARGET, late: false };
  return quarter < quarterOf(now) ? { text: `Late, was ${quarterLabel(quarter)}`, late: true } : { text: quarterLabel(quarter), late: false };
}

// The quarters the editor offers: last quarter (to keep an old date visible)
// through two years out.
export function quarterOptions(now = new Date(), current?: string | null): string[] {
  const start = addQuarters(quarterOf(now), -1);
  const out = Array.from({ length: 10 }, (_, i) => addQuarters(start, i));
  if (current && QUARTER_RE.test(current) && !out.includes(current)) out.unshift(current);
  return out;
}

// Timeline columns: every quarter that has an initiative, in order, then
// "Not dated yet" for scheduled initiatives without one. Quarters before this
// one fold into this one, so a late item reads as still in flight.
export type TimelineColumn<T> = { key: string; label: string; entries: T[] };
export function timelineColumns<T extends { targetQuarter: string | null; lane: string }>(
  entries: T[], now = new Date(),
): TimelineColumn<T>[] {
  const thisQ = quarterOf(now);
  const byQ = new Map<string, T[]>();
  const undated: T[] = [];
  for (const e of entries) {
    if (e.lane === "shipped") continue;
    if (!e.targetQuarter) { undated.push(e); continue; }
    const q = e.targetQuarter < thisQ ? thisQ : e.targetQuarter;
    byQ.set(q, [...(byQ.get(q) ?? []), e]);
  }
  const cols: TimelineColumn<T>[] = [...byQ.keys()].sort().map(q => ({ key: q, label: quarterLabel(q), entries: byQ.get(q)! }));
  if (undated.length) cols.push({ key: "undated", label: "Not dated yet", entries: undated });
  return cols;
}
