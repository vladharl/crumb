import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// A visitor of the public demo can run these server actions, and no others.
// Each one only reads. Add one here after you check that it writes nothing,
// sends nothing and calls no other service.
const READS = ["getPerson", "getReplyContext", "getStripeStatus", "tryRules"];

it("only actions that read run for a visitor of the demo", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(f =>
    f.isDirectory() ? files(join(dir, f.name)) : /\.tsx?$/.test(f.name) ? [join(dir, f.name)] : []);
  const found: string[] = [];
  for (const f of ["app", "components", "ee", "lib"].flatMap(files)) {
    if (f === join("lib", "auth.ts")) continue;
    // Each exported function with its body, up to the next one.
    for (const part of readFileSync(f, "utf8").split(/^(?=export )/m)) {
      if (!/demoReads: true/.test(part)) continue;
      found.push(part.match(/^export async function (\w+)/)?.[1] ?? f);
    }
  }
  expect(found.sort()).toEqual(READS);
});
