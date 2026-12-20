import { describe, expect, it } from "vitest";
import { cleanOptions, coerceValue, displayValue, pruneValues, withValue, type FieldDef } from "@/lib/custom-fields";

const sel: FieldDef = { id: "s", label: "Segment", type: "select", options: ["Enterprise", "SMB"] };
const multi: FieldDef = { id: "m", label: "Products", type: "multi_select", options: ["POS", "Payroll", "Online"] };
const num: FieldDef = { id: "n", label: "Seats", type: "number", options: [] };
const date: FieldDef = { id: "d", label: "Renewal", type: "date", options: [] };
const text: FieldDef = { id: "t", label: "Competitor", type: "text", options: [] };

describe("coerceValue", () => {
  it("matches a choice case-insensitively and stores its canonical spelling", () => {
    expect(coerceValue(sel, "smb")).toBe("SMB");
  });
  it("rejects a choice that isn't offered", () => {
    expect(() => coerceValue(sel, "Mid-market")).toThrow("bad_value");
  });
  it("treats blank as clear", () => {
    expect(coerceValue(sel, "")).toBeNull();
    expect(coerceValue(text, "   ")).toBeNull();
    expect(coerceValue(multi, [])).toBeNull();
    expect(coerceValue(num, "")).toBeNull();
  });
  it("keeps multi-select picks unique and in option order", () => {
    expect(coerceValue(multi, ["online", "POS", "Online"])).toEqual(["POS", "Online"]);
    expect(coerceValue(multi, "Payroll; POS")).toEqual(["POS", "Payroll"]);
  });
  it("parses numbers with separators and rejects junk", () => {
    expect(coerceValue(num, "1,200")).toBe(1200);
    expect(coerceValue(num, 3.5)).toBe(3.5);
    expect(() => coerceValue(num, "lots")).toThrow("bad_value");
  });
  it("accepts only ISO dates", () => {
    expect(coerceValue(date, "2027-03-31")).toBe("2027-03-31");
    expect(() => coerceValue(date, "03/31/2027")).toThrow("bad_value");
  });
});

describe("values maps", () => {
  it("sets and clears without touching other fields", () => {
    const v = withValue({ s: "SMB" }, "t", "Canny");
    expect(v).toEqual({ s: "SMB", t: "Canny" });
    expect(withValue(v, "s", null)).toEqual({ t: "Canny" });
  });
  it("prunes values of deleted fields and removed choices", () => {
    const shrunk: FieldDef = { ...multi, options: ["POS"] };
    expect(pruneValues([sel, shrunk], { s: "Gone", m: ["POS", "Payroll"], x: "orphan" })).toEqual({ m: ["POS"] });
  });
  it("returns the same object when nothing changes", () => {
    const v = { s: "SMB" };
    expect(pruneValues([sel], v)).toBe(v);
  });
});

describe("display", () => {
  it("joins lists and formats numbers", () => {
    expect(displayValue(multi, ["POS", "Online"])).toBe("POS, Online");
    expect(displayValue(num, 12000)).toBe("12,000");
    expect(displayValue(sel, undefined)).toBe("");
  });
  it("cleans option lists", () => {
    expect(cleanOptions([" A ", "a", "", "B"])).toEqual(["A", "B"]);
  });
});
