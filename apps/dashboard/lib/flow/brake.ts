// The brake: when too many automatic fixes turn out bad, Crumb stops starting
// them and asks an admin to look. One that went wrong on its way to the live
// app, or after it, is enough: nobody looked at that change before. Pure.

export const BRAKE_LOOK = 5;
export const BRAKE_BAD = 3;

export type Ended = { status: string; why: string | null; verdict: string | null };

// How one run ended. Null: it hasn't, or no change was made, which is the
// careful outcome and says nothing bad.
export function endedWell(r: Ended): boolean | null {
  if (r.verdict === "merged") return true;
  if (r.verdict === "rejected") return false;
  if (r.status === "people" && ["tests", "ship", "undone", "stuck"].includes(r.why ?? "")) return false;
  return null;
}

/** `runs` newest first. The newest five that ended, or fewer: three bad ones stop it, or one that shipped badly. */
export function brake(runs: readonly Ended[]): { bad: number; of: number } | null {
  const newest = runs.find((r) => endedWell(r) !== null);
  if (newest?.status === "people" && !newest.verdict && ["ship", "undone", "stuck"].includes(newest.why ?? "")) return { bad: 1, of: 1 };
  const last = runs.map(endedWell).filter((v) => v !== null).slice(0, BRAKE_LOOK);
  const bad = last.filter((v) => !v).length;
  return bad >= BRAKE_BAD ? { bad, of: last.length } : null;
}
