// Field-level hiding of ARR for roles without "arr.view" (lib/permissions).
// The server swaps every ARR amount for a stand-in before it leaves: the
// amount's rank among the values under the same key, plus 1/1024. Real
// amounts are whole cents, so a stand-in is easy to tell apart; formatArr
// shows it as "$•••". Ranks keep the order, so sorting by revenue and bar
// lengths still work, and the dollars never reach the browser.

const STEP = 1 / 1024;
const ARR_KEY = /^(arr|cents)$|^arr[A-Z]|Arr(Cents)?$|ArrCents$|ArrCents[A-Z]/;

/** Whether a number is a stand-in for a hidden amount (or a sum of them). */
export function isMaskedArr(n: number): boolean {
  return Number.isFinite(n) && !Number.isInteger(n) && Number.isInteger(n * 1024);
}

export const HIDDEN_ARR = "$•••";

/**
 * A copy of `value` with every number under an ARR-like key (arr, arrCents,
 * openArr, arrAtStakeCents, …) replaced by its rank stand-in. Strings and
 * other keys are left alone. Ranks are per key name across the whole value.
 */
export function maskArrDeep<T>(value: T): T {
  const byKey = new Map<string, Set<number>>();
  const collect = (v: unknown) => {
    if (Array.isArray(v)) { v.forEach(collect); return; }
    if (!v || typeof v !== "object" || v instanceof Date) return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (typeof x === "number" && ARR_KEY.test(k)) {
        let s = byKey.get(k);
        if (!s) byKey.set(k, (s = new Set()));
        s.add(x);
      } else collect(x);
    }
  };
  collect(value);
  const rank = new Map<string, Map<number, number>>();
  for (const [k, s] of byKey) {
    const sorted = [...s].sort((a, b) => a - b);
    rank.set(k, new Map(sorted.map((v, i) => [v, (v > 0 ? i + 1 : 0) + STEP])));
  }
  const rewrite = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(rewrite);
    if (!v || typeof v !== "object" || v instanceof Date) return v;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      out[k] = typeof x === "number" && ARR_KEY.test(k) ? rank.get(k)!.get(x)! : rewrite(x);
    }
    return out;
  };
  return rewrite(value) as T;
}

/** One amount, hidden without a rank (a total, a single account). */
export const maskOne = (_cents: number) => STEP;
