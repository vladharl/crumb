import { describe, expect, it } from "vitest";
import { EMPTY_PIPELINE, daysUntil, matchesPipeline, renewalLabel, renewingArr } from "@/lib/pipeline";
import { maskArrDeep, isMaskedArr } from "@/lib/arr-mask";

// Pipeline revenue and renewal ARR at risk, as the inbox filters and the
// thread card read them.

const NOW = Date.UTC(2026, 11, 20, 15, 0);
const day = (n: number) => Date.UTC(2026, 11, 20 + n);

describe("pipeline", () => {
  it("counts days to a date, today included", () => {
    expect(daysUntil(day(0), NOW)).toBe(0);
    expect(daysUntil(day(1), NOW)).toBe(1);
    expect(daysUntil(day(30), NOW)).toBe(30);
    expect(daysUntil(null, NOW)).toBeNull();
  });

  it("filters by deal kind, close date and renewal", () => {
    const p = { ...EMPTY_PIPELINE, dealKinds: ["open", "lost"] as const, nextCloseMs: day(40), nextRenewalMs: day(20) };
    const f = (x: Partial<{ pipe: string; closes: string; renews: string }>) =>
      matchesPipeline({ ...p, dealKinds: [...p.dealKinds] }, { pipe: null, closes: null, renews: null, ...x }, NOW);
    expect(f({ pipe: "open" })).toBe(true);
    expect(f({ pipe: "won" })).toBe(false);
    expect(f({ pipe: "none" })).toBe(false);
    expect(matchesPipeline(EMPTY_PIPELINE, { pipe: "none", closes: null, renews: null }, NOW)).toBe(true);
    expect(f({ closes: "30" })).toBe(false);
    expect(f({ closes: "90" })).toBe(true);
    expect(f({ renews: "30" })).toBe(true);
  });

  it("sums renewal ARR per window, each account once", () => {
    const rows = [
      { accountName: "A", renewalMs: day(10), arrCents: 100 },
      { accountName: "B", renewalMs: day(60), arrCents: 200 },
      { accountName: "C", renewalMs: day(170), arrCents: 400 },
    ];
    expect(renewingArr(rows, NOW)).toEqual({ d30ArrCents: 100, d90ArrCents: 300, d180ArrCents: 700 });
    expect(renewalLabel(day(10), NOW)).toBe("renews in 10d");
    expect(renewalLabel(day(200), NOW)).toBeNull();
  });

  it("hides deal amounts and pipeline from roles without ARR", () => {
    const m = maskArrDeep({ pipelineOpenArrCents: 15_600_000, linked: [{ amountCents: 12_000_000, name: "Deal" }], nextRenewalMs: day(3) });
    expect(isMaskedArr(m.pipelineOpenArrCents)).toBe(true);
    expect(isMaskedArr(m.linked[0]!.amountCents)).toBe(true);
    expect(m.nextRenewalMs).toBe(day(3));
  });
});
