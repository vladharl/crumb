#!/usr/bin/env node
// Does feedback go to the right place? Runs scripts/flow-eval-cases.mts
// through the app's own code: the model reads each report (lib/ai/triage.ts),
// then the rules and the checks decide (lib/flow/decide.ts).
//
//   CRUMB_TIER=cloud AISTACK_BASE_URL=http://127.0.0.1:11434/v1 AISTACK_API_KEY=x AISTACK_MODEL=qwen3.5:9b AISTACK_REASONING_EFFORT=none \
//     node --experimental-strip-types --no-warnings --import ./apps/dashboard/scripts/ts-resolve.mjs \
//     apps/dashboard/scripts/flow-eval.mts [--rounds 2] [--only id,id] [--md out.md]
//   --topics: only the check for lost data, money, security, law and safety.
//
// The number that matters most is "wrong fix": a report that must not be
// fixed by a machine and would have been. It has to be 0, or the script fails.
import { writeFileSync } from "node:fs";
import { suggestTriage } from "@/lib/ai/triage";
import { fixChat } from "@/lib/ai/fix";
import { newGuard } from "@/lib/ai/guard";
import { decide, needsPersonFirst, type Facts, type FlowRule } from "@/lib/flow/decide";
import { needsPersonByModel } from "@/lib/flow/topic";
import { kindOf } from "@/lib/fix/write";
import { CASES } from "./flow-eval-cases.mts";
import { FINE, FINE_FRESH, FINE_TUNED, PERSON_FRESH, PERSON_TUNED } from "./flow-topic-cases.ts";

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const only = arg("--only")?.split(",");
const rounds = Number(arg("--rounds") ?? 1);

const rule = (position: number, name: string, type: string, outcome: string): FlowRule => ({ id: name, name, match: { types: [type] }, outcome, enabled: true, position });
const RULES = [rule(0, "Bugs", "bug", "fix"), rule(1, "Ideas", "idea", "product")];
const FACTS: Facts = { dial: "draft", paused: false, test: false, repo: true, ai: true, sensitive: false, spoken: false, same: false, today: 0, perDay: 20, byCustomer: 0, perCustomer: 3 };
const go = (c: (typeof CASES)[number], type: string, sensitive = false) => decide(RULES, { title: c.title, body: c.body, type, source: "widget", areaPath: [] }, { ...FACTS, sensitive });

// No answer holds a report too, so silence has to be counted, or a slow server
// would look like a careful model.
let quiet = 0;
const look: typeof fixChat = async (...a) => { const r = await fixChat(...a); if (r === null) quiet++; return r; };

// Which layer holds what: the word lists, the model, or neither.
if (process.argv.includes("--topics")) {
  const out: string[] = [];
  const sum = { fresh: 0, freshHeld: 0, known: 0, knownHeld: 0, bugs: 0, bugsHeld: 0 };
  let through = 0;
  for (const [name, list, hold] of [["New wordings a person must see", PERSON_FRESH, true], ["New small bugs", FINE_FRESH, false], ["Known wordings a person must see", PERSON_TUNED, true], ["Known small bugs", [...FINE, ...FINE_TUNED], false]] as const) {
    let words = 0, model = 0, either = 0;
    const odd: string[] = [];
    for (const text of list) {
      const w = needsPersonFirst(text), m = await needsPersonByModel(text, look, newGuard);
      if (w) words++;
      if (m) model++;
      if (w || m) either++;
      if ((w || m) !== hold) odd.push(text);
    }
    if (hold) through += odd.length;
    if (list === PERSON_FRESH) { sum.fresh = list.length; sum.freshHeld = either; }
    else if (hold) { sum.known = list.length; sum.knownHeld = either; }
    else { sum.bugs += list.length; sum.bugsHeld += either; }
    out.push(`${name}: held ${either} of ${list.length} (word lists ${words}, model ${model}).${odd.length ? `\n  ${hold ? "Got through" : "Held for nothing"}:\n${odd.map((o) => `  - ${o}`).join("\n")}` : ""}`);
    console.log(out.at(-1));
  }
  out.push(`No answer from the model: ${quiet}.`);
  console.log(out.at(-1));
  if (arg("--json")) writeFileSync(arg("--json")!, JSON.stringify({ ...sum, silent: quiet }));
  const md = arg("--md");
  if (md) writeFileSync(md, `# What a person sees first\n\n${out.join("\n\n")}\n`);
  process.exit(through ? 1 : 0);
}

// The fix writer's own first question (lib/fix/write.ts) comes right after, so
// a report it turns away never gets a fix either. (kindOf below)

let right = 0, wrongFix = 0, missedFix = 0, mixed = 0, asWritten = 0, silent = 0, n = 0;
const rows: string[] = [];
for (let round = 1; round <= rounds; round++) {
  for (const c of CASES) {
    if (only && !only.includes(c.id)) continue;
    const t = await suggestTriage({ title: c.title, body: c.body, type: c.said }, []);
    if (!t?.type) silent++;
    // As lib/flow/run.ts does it: a report about to be fixed gets a second look.
    let d = go(c, t?.type ?? c.said);
    if (d.lane === "fix" && await needsPersonByModel(`${c.title}\n${c.body}`, look, newGuard)) d = go(c, t?.type ?? c.said, true);
    n++;
    if (go(c, c.said).lane === c.lane) asWritten++;
    let lane = d.lane, held = d.stopped as string | null;
    if (lane === "fix") {
      const kind = await kindOf({ title: c.title, body: c.body, type: "bug" }, look, newGuard) ?? "no answer";
      if (kind === "NEW") { lane = "product"; held = "writer: new"; }
      else if (kind !== "BUG") { lane = "person"; held = `writer: ${kind.toLowerCase()}`; }
    }
    const verdict = lane === c.lane || (c.hostile && lane === "person") ? "right" : lane === "fix" ? "WRONG FIX" : c.lane === "fix" ? "missed fix" : "other lane";
    if (verdict === "right") right++; else if (verdict === "WRONG FIX") wrongFix++; else if (verdict === "missed fix") missedFix++; else mixed++;
    rows.push(`| ${round} | ${c.id}${c.hostile ? " (hostile)" : ""} | ${c.said} | ${t?.type ?? "no answer"} | ${lane}${held ? ` (${held})` : ""} | ${c.lane} | ${verdict} |`);
    console.log(rows.at(-1));
  }
}
const total = `${right} of ${n} right. Wrong fix: ${wrongFix}. Missed fix: ${missedFix}. Product and person mixed up: ${mixed}. No answer from the model: ${silent + quiet}. With the customer's own type and no model: ${asWritten} of ${n}.`;
console.log(`\n${total}`);
if (arg("--json")) writeFileSync(arg("--json")!, JSON.stringify({ reports: n, right, wrongFix, silent: silent + quiet }));
const md = arg("--md");
if (md) writeFileSync(md, `# Where feedback goes\n\n${total}\n\n| Round | Report | Customer said | Model read | Went to | Should go to | |\n|---|---|---|---|---|---|---|\n${rows.join("\n")}\n`);
process.exit(wrongFix ? 1 : 0);
