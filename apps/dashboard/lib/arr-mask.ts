// Field-level hiding of ARR for roles without "arr.view" (lib/permissions).
// The server swaps every ARR amount for one stand-in, 1/1024, before it
// leaves. Real amounts are whole cents, so the stand-in is easy to tell apart;
// formatArr shows it as "$•••". Every amount gets the same stand-in, so a
// sort, a bar or a ranking built on it shows no order either (Vlad's call,
// 2026-12-20: hide the dollars and the revenue ranking).

const STEP = 1 / 1024;
export const ARR_KEY = /^(arr|cents|amountCents)$|^arr[A-Z]|Arr(Cents)?$|ArrCents$|ArrCents[A-Z]|^pipeline[A-Z]/;

/** Whether a number is a stand-in for a hidden amount (or a sum of them). */
export function isMaskedArr(n: number): boolean {
  return Number.isFinite(n) && !Number.isInteger(n) && Number.isInteger(n * 1024);
}

export const HIDDEN_ARR = "$•••";

/**
 * A copy of `value` with every number under an ARR-like key (arr, arrCents,
 * openArr, arrAtStakeCents, …) replaced by the stand-in. Strings and other
 * keys are left alone.
 */
export function maskArrDeep<T>(value: T): T {
  const rewrite = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(rewrite);
    if (!v || typeof v !== "object" || v instanceof Date) return v;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      out[k] = typeof x === "number" && ARR_KEY.test(k) ? STEP : rewrite(x);
    }
    return out;
  };
  return rewrite(value) as T;
}

/** One amount, hidden. */
export const maskOne = (_cents: number) => STEP;
