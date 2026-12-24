// Pipeline revenue per request: the CRM deals a request matters to, each
// counted once across the request and the duplicates merged into it, split
// into open, won and lost. Renewal ARR at risk: the ARR of the accounts
// asking that renew within 30, 90 or 180 days. Pure, so the inbox, the
// thread and the tests read it the same way.

export type DealKind = "open" | "won" | "lost";

export type RequestPipeline = {
  pipelineOpenArrCents: number;
  pipelineWonArrCents: number;
  pipelineLostArrCents: number;
  /** The kinds of the linked deals, for the Pipeline filter. */
  dealKinds: DealKind[];
  /** Epoch ms of the soonest open deal's close date, or null. */
  nextCloseMs: number | null;
  /** Epoch ms of the soonest renewal among the accounts asking, or null. */
  nextRenewalMs: number | null;
};

export const EMPTY_PIPELINE: RequestPipeline = {
  pipelineOpenArrCents: 0, pipelineWonArrCents: 0, pipelineLostArrCents: 0,
  dealKinds: [], nextCloseMs: null, nextRenewalMs: null,
};

const DAY = 86_400_000;

/** Whole days from now until `ms` (0 today, negative when past), or null. */
export function daysUntil(ms: number | null, now: number): number | null {
  if (ms === null) return null;
  return Math.ceil((ms - now) / DAY) || 0;
}

export function withinDays(ms: number | null, days: number, now: number): boolean {
  const d = daysUntil(ms, now);
  return d !== null && d >= 0 && d <= days;
}

// The inbox filters' values (URL params pipe, closes, renews).
export const PIPELINE_FILTERS = [
  { value: "open", label: "Open deals" },
  { value: "won", label: "Won deals" },
  { value: "lost", label: "Lost deals" },
  { value: "none", label: "No deals" },
] as const;
export const CLOSE_WINDOWS = [
  { value: "30", label: "In 30 days" },
  { value: "90", label: "In 90 days" },
] as const;
export const RENEW_WINDOWS = [
  { value: "30", label: "In 30 days" },
  { value: "90", label: "In 90 days" },
  { value: "180", label: "In 180 days" },
] as const;

export type PipelineFilter = (typeof PIPELINE_FILTERS)[number]["value"];

export function matchesPipeline(p: RequestPipeline, f: { pipe: string | null; closes: string | null; renews: string | null }, now: number): boolean {
  if (f.pipe === "none" && p.dealKinds.length) return false;
  if (f.pipe && f.pipe !== "none" && !p.dealKinds.includes(f.pipe as DealKind)) return false;
  if (f.closes && !withinDays(p.nextCloseMs, Number(f.closes), now)) return false;
  if (f.renews && !withinDays(p.nextRenewalMs, Number(f.renews), now)) return false;
  return true;
}

/** "renews in 12d", "renews today", or null past 180 days. */
export function renewalLabel(ms: number | null, now: number): string | null {
  const d = daysUntil(ms, now);
  if (d === null || d > 180) return null;
  if (d <= 0) return "renews today";
  return `renews in ${d}d`;
}

// Renewal ARR at risk, per window: each company once, in the tightest window
// it falls in and every wider one. `above`: the accounts over this one; when
// one of them renews in the same window, it covers this one.
export type RenewalRow = { id?: string; above?: string[]; accountName: string; renewalMs: number; arrCents: number };
export function renewingArr(rows: RenewalRow[], now: number): { d30ArrCents: number; d90ArrCents: number; d180ArrCents: number } {
  const sum = (days: number) => {
    const due = rows.filter(r => withinDays(r.renewalMs, days, now));
    const ids = new Set(due.map(r => r.id));
    return due.filter(r => !r.above?.some(id => id !== r.id && ids.has(id))).reduce((n, r) => n + r.arrCents, 0);
  };
  return { d30ArrCents: sum(30), d90ArrCents: sum(90), d180ArrCents: sum(180) };
}
