import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ASSISTANT_TOOLS } from "@/lib/mcp/tools";
import { OPEN_GAPS, PARITY } from "@/lib/mcp/parity";

// The rule in lib/mcp/parity.ts, held against the code: every action a team
// page can call is listed there, with a tool that exists or the reason none does.

const ROOT = resolve(__dirname, "../..");
const HOW = "List it in lib/mcp/parity.ts with the MCP tool that does it (lib/mcp/tools.ts).";

// The customer's side, signing in and signing up.
const OUTSIDE = ["app/[slug]/", "app/login/", "app/oauth/", "app/onboard/", "ee/app/signup/"];
// One component calls listed actions from small form handlers of its own.
const INLINE_OK = ["components/SetupChecklist.tsx"];

function walk(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === "node_modules" ? [] : walk(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

const files = ["app", "ee", "lib", "components"].flatMap(walk)
  // `pnpm dev` copies ee/app into app (scripts/apply-ee.mjs): count it once.
  .filter((f) => !(f.startsWith("app/") && existsSync(join(ROOT, "ee", f))))
  .filter((f) => !OUTSIDE.some((o) => f.startsWith(o)));
const src = (f: string) => readFileSync(join(ROOT, f), "utf8");

const EXPORT = /^export\s+(?:async\s+)?(?:function\s*\*?|const|let)\s+(\w+)/gm;
/** `export { a, b as c } from "…"`, `export * from "…"`, `export default …`. */
const OTHER_EXPORT = /^export\s+(?:default\b|\*|\{)/m;
const METHOD = /^(GET|POST|PUT|PATCH|DELETE)$/;

const actionFiles = files.filter((f) => /^\s*(?:\/\/[^\n]*\n|\s)*["']use server["']/.test(src(f)));
const routeFiles = files.filter((f) => /^(?:ee\/)?app\/\(app\)\/(?:.*\/)?route\.ts$/.test(f));

const found = new Set<string>();
for (const f of actionFiles) for (const m of src(f).matchAll(EXPORT)) found.add(`${f} ${m[1]}`);
for (const f of routeFiles) for (const m of src(f).matchAll(EXPORT)) if (METHOD.test(m[1]!)) found.add(`${f} ${m[1]}`);

const entries = Object.entries(PARITY).flatMap(([f, acts]) => Object.entries(acts).map(([name, p]) => ({ id: `${f} ${name}`, p })));
const listed = new Set(entries.map((e) => e.id));

describe("everything the app does, MCP does", () => {
  it("lists every action of the team's pages", () => {
    expect(found.size).toBeGreaterThan(200);
    expect([...found].filter((id) => !listed.has(id)), `New action without an MCP tool. ${HOW}`).toEqual([]);
  });

  it("lists nothing that is gone", () => {
    expect([...listed].filter((id) => !found.has(id)), "Moved, renamed or deleted: update lib/mcp/parity.ts.").toEqual([]);
  });

  it("sees every action: no re-exports, and none inside a component", () => {
    expect(actionFiles.filter((f) => OTHER_EXPORT.test(src(f))), "Export the action as a function, so this test can read its name.").toEqual([]);
    const inline = files.filter((f) => !actionFiles.includes(f) && /^\s*["']use server["'];?\s*$/m.test(src(f)));
    expect(inline.filter((f) => !INLINE_OK.includes(f)), `Put the action in an actions file. ${HOW}`).toEqual([]);
  });

  it("names tools an assistant can see", () => {
    const tools = new Set(ASSISTANT_TOOLS.map((t) => t.name));
    expect(entries.filter(({ p }) => "tool" in p && !tools.has(p.tool)).map((e) => e.id)).toEqual([]);
  });

  it("has exactly the open gaps it says", () => {
    const open = entries.filter(({ p }) => p.kind === "gap" || p.kind === "part").length;
    expect(open, "Closed one? Lower OPEN_GAPS. Added one? Build its tool instead.").toBe(OPEN_GAPS);
  });
});
