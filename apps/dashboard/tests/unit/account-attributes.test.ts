import { describe, expect, it } from "vitest";
import { arrCentsOf, parseAttributeRecords, planRecord, unknownKeys } from "@/lib/account-attributes";
import type { FieldDef } from "@/lib/custom-fields";

const SEG: FieldDef = { id: "11111111-1111-1111-1111-111111111111", label: "Segment", type: "select", options: ["Enterprise", "SMB"] };
const REG: FieldDef = { id: "22222222-2222-2222-2222-222222222222", label: "Regions", type: "multi_select", options: ["NA", "EMEA", "APAC"] };
const FIELDS = [SEG, REG];

describe("parseAttributeRecords", () => {
  it("reads CSV with a header, keeping reserved keys apart from fields", () => {
    const { records, error } = parseAttributeRecords("Name,ARR,Segment,Regions\nAcme,\"48,000\",smb,\"EMEA; NA\"\n");
    expect(error).toBeUndefined();
    expect(records).toEqual([{ line: 1, name: "Acme", arr: "48,000", fields: { Segment: "smb", Regions: "EMEA; NA" } }]);
  });

  it("reads NDJSON and a JSON array, with a nested fields object", () => {
    const nd = parseAttributeRecords('{"crm_id":"c1","arr":10}\n\n{"id":"a2","fields":{"Segment":"SMB"}}');
    expect(nd.records.map(r => [r.line, r.crmId, r.id, r.fields])).toEqual([[1, "c1", undefined, {}], [2, undefined, "a2", { Segment: "SMB" }]]);
    expect(parseAttributeRecords('[{"name":"A"}]').records[0]!.name).toBe("A");
  });

  it("names bad input", () => {
    expect(parseAttributeRecords("").error).toBeTruthy();
    expect(parseAttributeRecords("[1,2").error).toMatch(/doesn't parse/);
    expect(parseAttributeRecords('{"a":1}\n{oops').error).toMatch(/Line 2/);
    expect(parseAttributeRecords("name\n").error).toMatch(/header row/);
  });
});

describe("arrCentsOf", () => {
  it("takes dollars with $ and commas, or cents, and a blank as 0", () => {
    expect(arrCentsOf({ line: 1, fields: {}, arr: "$48,000" })).toBe(4_800_000);
    expect(arrCentsOf({ line: 1, fields: {}, arrCents: 123 })).toBe(123);
    expect(arrCentsOf({ line: 1, fields: {}, arr: "" })).toBe(0);
    expect(arrCentsOf({ line: 1, fields: {} })).toBeNull();
    expect(() => arrCentsOf({ line: 1, fields: {}, arr: "lots" })).toThrow();
    expect(() => arrCentsOf({ line: 1, fields: {}, arr: -5 })).toThrow();
  });
});

describe("planRecord", () => {
  const cur = { arrCents: 100, values: { [SEG.id]: "Enterprise" } };

  it("sets fields by label (any case), keeps left-out ones, and lists what changed", () => {
    const p = planRecord({ line: 3, fields: { regions: "apac, na" } }, FIELDS, cur);
    expect(p).toEqual({ line: 3, ok: true, arrCents: null, values: { [SEG.id]: "Enterprise", [REG.id]: ["NA", "APAC"] }, changed: ["Regions"] });
  });

  it("clears on a blank, and reports no change when nothing differs", () => {
    const p = planRecord({ line: 1, fields: { Segment: "" } }, FIELDS, cur);
    expect(p.ok && p.values).toEqual({});
    const same = planRecord({ line: 1, arrCents: 100, fields: { Segment: "enterprise" } }, FIELDS, cur);
    expect(same.ok && same.changed).toEqual([]);
  });

  it("fails the whole record on a value the field can't hold, naming the choices", () => {
    const p = planRecord({ line: 7, arr: 5, fields: { Segment: "Mid" } }, FIELDS, cur);
    expect(p).toEqual({ line: 7, ok: false, error: '"Mid" doesn\'t fit Segment. Choices: Enterprise, SMB.' });
  });

  it("lists keys that match no field", () => {
    expect(unknownKeys([{ line: 1, fields: { Segment: "SMB", Plan: "Pro" } }], FIELDS)).toEqual(["Plan"]);
  });
});
