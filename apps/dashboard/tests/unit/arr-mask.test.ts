import { describe, expect, it } from "vitest";
import { isMaskedArr, maskArrDeep } from "@/lib/arr-mask";
import { formatArr } from "@/lib/priority";

describe("ARR masking", () => {
  it("swaps ARR-like keys for ranked stand-ins and keeps their order", () => {
    const rows = [
      { name: "Acme", arrCents: 4_800_000, arrAtStakeCents: 9_000_000, replyCount: 3 },
      { name: "Vora", arrCents: 600_000, arrAtStakeCents: 600_000, replyCount: 1 },
      { name: "Nil", arrCents: 0, arrAtStakeCents: 0, replyCount: 0 },
    ];
    const m = maskArrDeep({ rows, total: { openArr: 5_400_000 }, at: new Date(0) });
    const a = m.rows.map(r => r.arrCents);
    expect(a.every(isMaskedArr)).toBe(true);
    expect(a[0]! > a[1]! && a[1]! > a[2]!).toBe(true);
    expect(m.rows.map(r => r.replyCount)).toEqual([3, 1, 0]);
    expect(m.rows[0]!.name).toBe("Acme");
    expect(isMaskedArr(m.total.openArr)).toBe(true);
    expect(m.at).toBeInstanceOf(Date);
    expect(JSON.stringify(m)).not.toMatch(/4800000|9000000|5400000|600000/);
  });

  it("formatArr shows a stand-in, or a sum of them, as hidden; real cents as dollars", () => {
    const m = maskArrDeep([{ arr: 100 }, { arr: 200 }]);
    expect(formatArr(m[1]!.arr, " ARR")).toBe("$••• ARR");
    expect(formatArr(m[0]!.arr + m[1]!.arr)).toBe("$•••");
    expect(formatArr(4_800_000)).toBe("$48k");
    expect(formatArr(0)).toBe("ARR not set");
  });

});
