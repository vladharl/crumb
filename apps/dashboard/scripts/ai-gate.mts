#!/usr/bin/env node
// Runs the AI tests that decide if a change may go live, on the model that
// production uses, and writes ai-gate.json. Commit that file with the change:
// without it tests/unit/ai-gate.test.ts fails and nothing merges.
//
//   CRUMB_TIER=cloud AISTACK_BASE_URL=http://127.0.0.1:11434/v1 AISTACK_API_KEY=x AISTACK_MODEL=qwen3.5:9b AISTACK_REASONING_EFFORT=none \
//     node --experimental-strip-types --no-warnings --import ./apps/dashboard/scripts/ts-resolve.mjs \
//     apps/dashboard/scripts/ai-gate.mts --shop ../tiny-oven [--out <folder for the details>]
//
// --shop: a checkout of github.com/vladharl/tiny-oven at ace5af2, bugs and all.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gatePrint } from "./ai-gate-files.ts";

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const shop = arg("--shop"), model = process.env.AISTACK_MODEL;
if (!shop || !model) { console.error("Pass --shop <checkout> and set AISTACK_MODEL."); process.exit(2); }
const here = fileURLToPath(new URL(".", import.meta.url)), root = join(here, "..");
const out = arg("--out") ?? mkdtempSync(join(tmpdir(), "ai-gate-"));
const print = gatePrint(root);

function run(script: string, name: string, ...args: string[]) {
  const json = join(out, `${name}.json`);
  spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", join(here, "ts-resolve.mjs"), join(here, script), ...args, "--json", json, "--md", join(out, `${name}.md`)], { stdio: "inherit", env: process.env });
  return JSON.parse(readFileSync(json, "utf8"));
}
const topics = run("flow-eval.mts", "topics", "--topics");
const flow = run("flow-eval.mts", "flow", "--rounds", "2");
const fixes = run("fix-eval.mts", "fixes", "--repo", shop, "--cases", "shop", "--prove", "node --test");

// Ollama's own fingerprint of the model, when it is the server.
const digest = await fetch(new URL("/api/tags", process.env.AISTACK_BASE_URL)).then((r) => r.json())
  .then((d: { models?: Array<{ name: string; digest: string }> }) => d.models?.find((m) => m.name === model)?.digest ?? null).catch(() => null);
if (gatePrint(root) !== print) { console.error("The code changed while the tests ran. Run them again."); process.exit(2); }

const gate = { model, digest, at: new Date().toISOString(), print, flow, topics, fixes };
writeFileSync(join(root, "ai-gate.json"), `${JSON.stringify(gate, null, 2)}\n`);
const { gateProblems } = await import("../lib/flow/gate.ts");
const bad = gateProblems(gate);
console.log(bad.length ? `\nMay not go live:\n${bad.map((b) => `- ${b}`).join("\n")}` : "\nMay go live.");
process.exit(bad.length ? 1 : 0);
