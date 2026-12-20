import { describe, expect, it } from "vitest";
import { dropRows, flatten, indentRows, moveRows, outdentRows, type EditorRow } from "@/lib/map-outline";

// T1 > A1 > S1, A2 ; T2 > A3
const rows = (): EditorRow[] => [
  { id: "T1", name: "T1", count: 0, depth: 0 },
  { id: "A1", name: "A1", count: 0, depth: 1 },
  { id: "S1", name: "S1", count: 0, depth: 2 },
  { id: "A2", name: "A2", count: 0, depth: 1 },
  { id: "T2", name: "T2", count: 0, depth: 0 },
  { id: "A3", name: "A3", count: 0, depth: 1 },
];
const shape = (r: EditorRow[] | null) => r?.map((x) => `${"-".repeat(x.depth)}${x.id}`).join(" ");

describe("map outline", () => {
  it("turns depths into parent ids", () => {
    expect(flatten(rows()).map((n) => [n.id, n.parentId])).toEqual([
      ["T1", null], ["A1", "T1"], ["S1", "A1"], ["A2", "T1"], ["T2", null], ["A3", "T2"],
    ]);
  });

  it("indents a row under the one above, and stops at three levels", () => {
    expect(shape(indentRows(rows(), "A2"))).toBe("T1 -A1 --S1 --A2 T2 -A3");
    expect(shape(indentRows(rows(), "T2"))).toBe("T1 -A1 --S1 -A2 -T2 --A3");
    // Already one level under the row above, or the very first row.
    expect(indentRows(rows(), "S1")).toBeNull();
    expect(indentRows(rows(), "A1")).toBeNull();
    expect(indentRows(rows(), "T1")).toBeNull();
    // An area with a sub-area can't go under another area: the sub-area would be a fourth level.
    const deep = [...rows().slice(0, 2), { id: "A2", name: "", count: 0, depth: 1 }, { id: "S2", name: "", count: 0, depth: 2 }];
    expect(indentRows(deep, "A2")).toBeNull();
  });

  it("outdents a row; the siblings below it become its children", () => {
    expect(shape(outdentRows(rows(), "A1"))).toBe("T1 A1 -S1 -A2 T2 -A3");
    expect(outdentRows(rows(), "T1")).toBeNull();
  });

  it("moves a row with what sits under it, crossing into the next parent at the edge", () => {
    expect(shape(moveRows(rows(), "A1", 1))).toBe("T1 -A2 -A1 --S1 T2 -A3");
    expect(shape(moveRows(rows(), "A2", 1))).toBe("T1 -A1 --S1 T2 -A2 -A3");
    expect(shape(moveRows(rows(), "A3", -1))).toBe("T1 -A1 --S1 -A2 -A3 T2");
    expect(shape(moveRows(rows(), "T2", -1))).toBe("T2 -A3 T1 -A1 --S1 -A2");
    expect(moveRows(rows(), "T1", -1)).toBeNull();
  });

  it("drops a block before a row at its level, or into a row above its level", () => {
    expect(shape(dropRows(rows(), "A1", "A3"))).toBe("T1 -A2 T2 -A1 --S1 -A3");
    expect(shape(dropRows(rows(), "S1", "A2"))).toBe("T1 -A1 -A2 --S1 T2 -A3");
    expect(shape(dropRows(rows(), "A3", "T1"))).toBe("T1 -A3 -A1 --S1 -A2 T2");
    // A block can't land inside itself, or go past three levels.
    expect(dropRows(rows(), "T1", "S1")).toBeNull();
    expect(dropRows(rows(), "A1", "S1")).toBeNull();
    expect(dropRows(rows(), "T1", "A3")).toBeNull();
  });
});
