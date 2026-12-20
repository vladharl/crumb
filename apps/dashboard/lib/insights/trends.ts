// Change against the prior period, with a test of whether it is more than
// noise. Both periods are the same length, so if nothing changed each request
// is equally likely to fall in either one. Given n requests in total, the count
// in the current period is then Binomial(n, 1/2). The two-sided exact test
// gives the chance of a split at least this uneven by luck alone.

const logFact = (() => {
  const cache = [0];
  return (n: number): number => {
    for (let i = cache.length; i <= n; i++) cache[i] = cache[i - 1]! + Math.log(i);
    return cache[n]!;
  };
})();

/** P(X = k) for X ~ Binomial(n, 1/2). */
function pmfHalf(k: number, n: number): number {
  return Math.exp(logFact(n) - logFact(k) - logFact(n - k) - n * Math.LN2);
}

/** Two-sided exact binomial p-value for k of n at p = 1/2. */
export function splitPValue(cur: number, prev: number): number {
  const n = cur + prev;
  if (n === 0) return 1;
  const k = Math.min(cur, prev);
  let tail = 0;
  for (let i = 0; i <= k; i++) tail += pmfHalf(i, n);
  return Math.min(1, 2 * tail);
}

export const SIGNIFICANT_AT = 0.05;
/** Fewer requests than this in both periods together says nothing. */
export const MIN_TOTAL = 4;

export type Mover = { id: string; name: string; cur: number; prev: number; p: number; significant: boolean };

/** Rows with enough data, the clearest changes first. */
export function rankMovers<T extends { id: string; name: string; cur: number; prev: number }>(list: T[], limit = 8): Mover[] {
  return list
    .filter(r => r.cur + r.prev >= MIN_TOTAL && r.cur !== r.prev)
    .map(r => {
      const p = splitPValue(r.cur, r.prev);
      return { id: r.id, name: r.name, cur: r.cur, prev: r.prev, p, significant: p < SIGNIFICANT_AT };
    })
    .sort((a, b) => a.p - b.p || Math.abs(b.cur - b.prev) - Math.abs(a.cur - a.prev))
    .slice(0, limit);
}

/** "+150%", "−40%" or "new". */
export function changeText(cur: number, prev: number): string {
  if (!prev) return "new";
  const ch = Math.round(((cur - prev) / prev) * 100);
  return `${ch > 0 ? "+" : "−"}${Math.abs(ch)}%`;
}
