// The ARR of a set of customers, each company once: the same rule as the SQL
// function crumb_accounts_arr (migration 0092), for sums made in code. A
// location stands for its billing account, an account whose parent is in the
// set is covered by it, and each one left counts its own ARR or what the
// accounts under it add up to, whichever is larger.
// tests/unit/accounts-arr.test.ts holds the two to the same answers.

export type ArrAccount = { id: string; arrCents: number; level: string; parentId: string | null };

const DEPTH = 5;

/** Sums over `all`, a workspace's accounts: `arr` in cents and `count`, where a location is its billing account. */
export function arrSums(all: ArrAccount[]): { arr: (ids: Iterable<string>) => number; count: (ids: Iterable<string>) => number } {
  const by = new Map(all.map(a => [a.id, a]));
  const kids = new Map<string, ArrAccount[]>();
  for (const a of all) if (a.parentId && a.parentId !== a.id) kids.set(a.parentId, [...(kids.get(a.parentId) ?? []), a]);
  const worth = new Map<string, number>();
  const rollup = (a: ArrAccount, depth = 0): number => {
    if (depth >= DEPTH) return a.arrCents;
    const known = depth === 0 ? worth.get(a.id) : undefined;
    if (known !== undefined) return known;
    const n = Math.max(a.arrCents, (kids.get(a.id) ?? []).reduce((t, k) => t + rollup(k, depth + 1), 0));
    if (depth === 0) worth.set(a.id, n);
    return n;
  };
  const payers = (ids: Iterable<string>) => {
    const out = new Set<string>();
    for (const id of ids) {
      const a = by.get(id);
      if (a) out.add(a.level === "location" && a.parentId ? a.parentId : a.id);
    }
    return out;
  };
  return {
    count: ids => payers(ids).size,
    arr: ids => {
      const set = payers(ids);
      let total = 0;
      for (const id of set) {
        const a = by.get(id);
        if (!a) continue;
        let covered = false;
        for (let up = a, n = 0; up.parentId && up.parentId !== up.id && n < DEPTH && !covered; n++) {
          covered = up.parentId !== id && set.has(up.parentId);
          const next = by.get(up.parentId);
          if (!next) break;
          up = next;
        }
        if (!covered) total += rollup(a);
      }
      return total;
    },
  };
}
