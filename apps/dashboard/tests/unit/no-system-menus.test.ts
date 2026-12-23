import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// The app draws its own menus and calendars; the browser's never show.
it("no screen uses a system menu or calendar", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(f =>
    f.isDirectory() ? files(join(dir, f.name)) : f.name.endsWith(".tsx") ? [join(dir, f.name)] : []);
  const found = ["app", "components"].flatMap(files)
    .filter(f => /<select\b|<datalist\b|type="(date|time|month|week|datetime-local)"/.test(readFileSync(f, "utf8")));
  expect(found).toEqual([]);
});
