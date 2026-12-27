export type BoardCol = "now" | "next" | "later";
export type BoardKey = BoardCol | "unscheduled" | "shipped";

export const COLUMNS: Array<{ key: BoardKey; label: string; hint: string }> = [
  { key: "unscheduled", label: "Unscheduled", hint: "Not on the public roadmap" },
  { key: "now", label: "Now", hint: "Shipping / in progress" },
  { key: "next", label: "Next", hint: "Up soon" },
  { key: "later", label: "Later", hint: "On the horizon" },
  { key: "shipped", label: "Shipped", hint: "Recently shipped first" },
];
