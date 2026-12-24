import { describe, expect, it } from "vitest";
import { placeNames } from "@/lib/flow/place";

describe("where a request goes, by name", () => {
  it("says the team and the teammate, not the lane, when a person takes it", () => {
    expect(placeNames({ team: "Support", lane: "person", person: "Lena" })).toEqual(["Support", "Lena"]);
    expect(placeNames({ lane: "person", person: "Lena" })).toEqual(["Lena"]);
    expect(placeNames({ lane: "person" })).toEqual(["A teammate"]);
  });
  it("puts a fix first, also inside a team", () => {
    expect(placeNames({ team: "Bugs", lane: "fix", person: "Kwame" })).toEqual(["Auto-fix", "Bugs", "Kwame"]);
  });
  it("says a team named like its lane once", () => {
    expect(placeNames({ team: "Product team", lane: "product", person: "Hana" })).toEqual(["Product team", "Hana"]);
    expect(placeNames({ lane: null })).toEqual([]);
  });
});
