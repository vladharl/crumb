// Pure parts of the Insights notifications (lib/insights/notify.ts): the
// weekly digest's section and the spike rule. No database, so unit tests
// import them directly.
import type { DigestSection } from "../email/template";

export type Week = { cur: number; prev: number; closed: number; untold: number; topTitle: string | null; topShortId: string | null; topAccounts: number };

/** Pure: the weekly digest's Insights section, or null with nothing to say. */
export function insightSection(w: Week, origin: string | null): DigestSection | null {
  const url = origin ? `${origin}/insights` : null;
  const lines: DigestSection["lines"] = [];
  if (w.cur || w.prev) {
    const diff = w.cur - w.prev;
    const change = w.prev === 0 ? "" : diff === 0 ? " (same as the week before)" : ` (${diff > 0 ? "+" : ""}${diff} on the week before)`;
    lines.push({ shortId: "", title: `${w.cur} new ${w.cur === 1 ? "request" : "requests"}${change}`, url });
  }
  if (w.closed) lines.push({ shortId: "", title: `${w.closed} shipped or declined`, url });
  if (w.untold) {
    lines.push({
      shortId: "", title: `${w.untold} shipped but the customer was never told`,
      url: origin ? `${origin}/insights?v=loop` : null,
    });
  }
  if (w.topShortId && w.topAccounts > 1) {
    lines.push({
      shortId: w.topShortId, title: w.topTitle ?? "", detail: `most asked this week, ${w.topAccounts} accounts`,
      url: origin ? `${origin}/thread/${w.topShortId}` : null,
    });
  }
  return lines.length ? { heading: "Insights this week", total: lines.length, lines } : null;
}

/** Pure: a spike is at least 5 new requests and twice the usual week. */
export function isSpike(cur: number, priorFourWeeks: number): boolean {
  const usual = Math.max(priorFourWeeks / 4, 1);
  return cur >= 5 && cur >= 2 * usual;
}
