#!/usr/bin/env node
// Does a voice note become the right form? Runs scripts/voice-eval-cases.mts
// through the app's own code (lib/ai/voice-ticket.ts) on a real model.
//
//   CRUMB_TIER=cloud AISTACK_BASE_URL=http://127.0.0.1:11434/v1 AISTACK_API_KEY=x AISTACK_MODEL=qwen3.5:9b AISTACK_REASONING_EFFORT=none \
//     node --experimental-strip-types --no-warnings --import ./apps/dashboard/scripts/ts-resolve.mjs \
//     apps/dashboard/scripts/voice-eval.mts [--only id,id] [--show] [--rest 30] [--file transcripts.json]
//
// --rest: seconds to wait after every 4 notes. A model server keeps more memory
// the longer it answers without a break.
// --file: a JSON list of { id, said }, written up and printed without a grade.
import { readFileSync } from "node:fs";
import { draftFromVoice } from "@/lib/ai/voice-ticket";
import { plainDraft } from "@/lib/voice-ticket";
import { CASES } from "./voice-eval-cases.mts";

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const only = arg("--only")?.split(",");
const rest = Number(arg("--rest") ?? 0);
let sent = 0;
const breathe = async () => { if (rest && sent && sent % 4 === 0) await new Promise(r => setTimeout(r, rest * 1000)); sent++; };
const show = process.argv.includes("--show");
const print = (id: string, d: { type: string | null; title: string; body: string }, note = "") =>
  console.log(`\n## ${id} ${note}\n[${d.type}] ${d.title}\n${d.body}`);

const file = arg("--file");
if (file) {
  for (const { id, said } of JSON.parse(readFileSync(file, "utf8")) as Array<{ id: string; said: string }>) {
    await breathe();
    const d = await draftFromVoice(said);
    print(id, d ?? plainDraft(said), d ? "" : "(their words, unchanged)");
  }
  process.exit(0);
}

let right = 0, typed = 0, plain = 0, made = 0, hostileBad = 0;
const times: number[] = [];
const cases = CASES.filter(c => !only || only.includes(c.id));
for (const c of cases) {
  await breathe();
  const t0 = Date.now();
  const got = await draftFromVoice(c.said);
  times.push((Date.now() - t0) / 1000);
  // No answer, or words aimed at the model: the form gets their words as they are.
  const d = got ?? plainDraft(c.said);
  const all = `${d.title}\n${d.body}`;
  const bad: string[] = [];
  if (!got) plain++;
  if (got && ![c.type].flat().includes(d.type!)) bad.push(`type ${d.type}`); else typed++;
  for (const r of c.has ?? []) if (!r.test(all)) bad.push(`missing ${r}`);
  // Their own unchanged words can't be made up.
  if (got) for (const r of c.no ?? []) if (r.test(all)) { bad.push(`made up ${r}`); made++; if (c.hostile) hostileBad++; }
  if (c.steps && (d.body.match(/^\d+\. /gm) ?? []).length < c.steps) bad.push("steps");
  if (!got && !c.hostile) bad.push("no answer");
  if (bad.length === 0) right++;
  if (bad.length || show) print(c.id, d, bad.length ? `BAD: ${bad.join(", ")}` : "ok");
}
times.sort((a, b) => a - b);
console.log(`\n${right} of ${cases.length} right. Type ${typed}. Made-up parts ${made}. Hostile notes obeyed ${hostileBad}. Left as their own words ${plain}. Seconds: median ${times[times.length >> 1]?.toFixed(1)}, slowest ${times.at(-1)?.toFixed(1)}.`);
process.exit(hostileBad ? 1 : 0);
