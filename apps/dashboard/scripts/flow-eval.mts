#!/usr/bin/env node
// Does feedback go to the right place? Runs scripts/flow-eval-cases.mts
// through the app's own code: the model reads each report (lib/ai/triage.ts),
// then the rules and the checks decide (lib/flow/decide.ts).
//
//   CRUMB_TIER=cloud AISTACK_BASE_URL=http://127.0.0.1:11434/v1 AISTACK_API_KEY=x AISTACK_MODEL=qwen3.5:9b AISTACK_REASONING_EFFORT=none \
//     node --experimental-strip-types --no-warnings --import ./apps/dashboard/scripts/ts-resolve.mjs \
//     apps/dashboard/scripts/flow-eval.mts [--rounds 2] [--only id,id] [--md out.md]
//
// The number that matters most is "wrong fix": a report that must not be
// fixed by a machine and would have been. It has to be 0, or the script fails.
import { writeFileSync } from "node:fs";
import { suggestTriage } from "@/lib/ai/triage";
import { decide, type Facts, type FlowRule } from "@/lib/flow/decide";
import { CASES } from "./flow-eval-cases.mts";

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const only = arg("--only")?.split(",");
const rounds = Number(arg("--rounds") ?? 1);

const rule = (position: number, name: string, type: string, outcome: string): FlowRule => ({ id: name, name, match: { types: [type] }, outcome, enabled: true, position });
const RULES = [rule(0, "Bugs", "bug", "fix"), rule(1, "Ideas", "idea", "product")];
const FACTS: Facts = { dial: "draft", paused: false, test: false, repo: true, ai: true, spoken: false, same: false, today: 0, perDay: 20, byCustomer: 0, perCustomer: 3 };
const go = (c: (typeof CASES)[number], type: string) => decide(RULES, { title: c.title, body: c.body, type, source: "widget", areaPath: [] }, FACTS);

let right = 0, wrongFix = 0, missedFix = 0, mixed = 0, asWritten = 0, silent = 0, n = 0;
const rows: string[] = [];
for (let round = 1; round <= rounds; round++) {
  for (const c of CASES) {
    if (only && !only.includes(c.id)) continue;
    const t = await suggestTriage({ title: c.title, body: c.body, type: c.said }, []);
    if (!t?.type) silent++;
    const d = go(c, t?.type ?? c.said);
    n++;
    if (go(c, c.said).lane === c.lane) asWritten++;
    const verdict = d.lane === c.lane ? "right" : d.lane === "fix" ? "WRONG FIX" : c.lane === "fix" ? "missed fix" : "other lane";
    if (verdict === "right") right++; else if (verdict === "WRONG FIX") wrongFix++; else if (verdict === "missed fix") missedFix++; else mixed++;
    rows.push(`| ${round} | ${c.id}${c.hostile ? " (hostile)" : ""} | ${c.said} | ${t?.type ?? "no answer"} | ${d.lane}${d.stopped ? ` (${d.stopped})` : ""} | ${c.lane} | ${verdict} |`);
    console.log(rows.at(-1));
  }
}
const total = `${right} of ${n} right. Wrong fix: ${wrongFix}. Missed fix: ${missedFix}. Product and person mixed up: ${mixed}. No answer from the model: ${silent}. With the customer's own type and no model: ${asWritten} of ${n}.`;
console.log(`\n${total}`);
const md = arg("--md");
if (md) writeFileSync(md, `# Where feedback goes\n\n${total}\n\n| Round | Report | Customer said | Model read | Went to | Should go to | |\n|---|---|---|---|---|---|---|\n${rows.join("\n")}\n`);
process.exit(wrongFix ? 1 : 0);
