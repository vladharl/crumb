import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

// The dashboard uses its own Dropdown (@crumb/ui), never the browser's menu.
const ROOT = resolve(__dirname, "../..");
const DIRS = ["app", "components", "../../packages/ui/src", "ee"];

test("no <select> or <datalist> in the dashboard", () => {
  const found = DIRS.flatMap(dir =>
    readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
      .filter(f => f.endsWith(".tsx") && !f.includes("node_modules"))
      .filter(f => /<(select|datalist)\b/.test(readFileSync(join(ROOT, dir, f), "utf8")))
      .map(f => join(dir, f)));
  expect(found).toEqual([]);
});
