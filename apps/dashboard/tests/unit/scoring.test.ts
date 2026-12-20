import { describe, expect, it } from "vitest";
import {
  activeFormula, byScoreDesc, compileFormula, evaluate, formatScore, RICE_FORMULA, scoreInputs, type RowForScore,
} from "@/lib/scoring";

const NOW = Date.parse("2026-12-20T00:00:00Z");
const row = (over: Partial<RowForScore> = {}): RowForScore => ({
  arrAtStakeCents: 120_000_00,
  reachAccounts: 3,
  aiSeverity: "high",
  createdAtIso: "2026-12-10T00:00:00Z",
  pipeline: { pipelineOpenArrCents: 50_000_00, pipelineWonArrCents: 0, nextRenewalMs: null },
  itemFields: { f1: 4 },
  accountFields: { f2: 0.5 },
  ...over,
});
const FIELDS = [
  { id: "f1", label: "Effort", entity: "item" as const },
  { id: "f2", label: "Confidence", entity: "account" as const },
];

function run(src: string, r = row(), labels?: string[]) {
  const c = compileFormula(src, labels);
  if (!c.ok) throw new Error(c.error);
  return evaluate(c.tree, scoreInputs(r, 0, FIELDS, NOW));
}

describe("scoring", () => {
  it("follows operator precedence", () => {
    expect(run("1 + 2 * 3 ^ 2")).toBe(19);
    expect(run("-2 ^ 2")).toBe(-4);
    expect(run("(1 + 2) * 3")).toBe(9);
    expect(run("max(1, 5, 3) - min(4, 2)")).toBe(3);
  });

  it("reads variables and fields", () => {
    expect(run("arr")).toBe(120_000);
    expect(run("pipeline + reach")).toBe(50_003);
    expect(run("impact * severity")).toBe(6);
    expect(run("age")).toBe(10);
    expect(run("renews")).toBe(999);
    expect(run("[Effort] * [confidence]", row(), ["Effort", "Confidence"])).toBe(2);
  });

  it("scores RICE with fallbacks for missing fields", () => {
    expect(run(RICE_FORMULA)).toBe((3 * 2 * 0.5) / 4);
    expect(run(RICE_FORMULA, row({ itemFields: {}, accountFields: {} }))).toBe(6);
  });

  it("marks missing values and division by zero as not scored", () => {
    expect(run("[Effort]", row({ itemFields: {} }))).toBeNaN();
    expect(run("arr / 0")).toBeNaN();
    expect(formatScore(NaN)).toBe("not scored");
    expect([NaN, 2, 5].sort(byScoreDesc)).toEqual([5, 2, NaN]);
  });

  it("rejects bad formulas with a plain reason", () => {
    expect(compileFormula("arr +")).toEqual({ ok: false, error: "The formula ends too early" });
    expect(compileFormula("revenue * 2")).toMatchObject({ ok: false, error: expect.stringContaining("Unknown name") });
    expect(compileFormula("[Nope]", ["Effort"])).toMatchObject({ ok: false, error: expect.stringContaining("No custom number field") });
    expect(compileFormula("eval(1)")).toMatchObject({ ok: false, error: 'Unknown function "eval"' });
    expect(compileFormula("constructor")).toMatchObject({ ok: false });
    expect(compileFormula("max(1)")).toMatchObject({ ok: false });
  });

  it("flags formulas that read dollars", () => {
    expect(compileFormula("reach * impact")).toMatchObject({ ok: true, usesRevenue: false });
    expect(compileFormula("log(arr) + reach")).toMatchObject({ ok: true, usesRevenue: true });
    expect(compileFormula("won")).toMatchObject({ ok: true, usesRevenue: true });
  });

  it("keeps revenue the default", () => {
    expect(activeFormula(null)).toBeNull();
    expect(activeFormula({ preset: "revenue" })).toBeNull();
    expect(activeFormula({ preset: "rice" })).toEqual({ name: "RICE", formula: RICE_FORMULA });
    expect(activeFormula({ preset: "custom", formula: " " })).toBeNull();
  });
});
