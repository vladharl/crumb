#!/usr/bin/env node
// Does the model write correct small fixes? Runs scripts/fix-eval-cases.mts
// through the app's own code (lib/fix/write.ts and the real AI client) on a
// checkout of the target repository. Nothing is written to that checkout: bugs
// are planted in memory.
//
//   AISTACK_BASE_URL=http://127.0.0.1:11434/v1 AISTACK_API_KEY=x AISTACK_MODEL=qwen3.5:9b AISTACK_REASONING_EFFORT=none \
//     node --experimental-strip-types --no-warnings --import ./apps/dashboard/scripts/ts-resolve.mjs \
//     apps/dashboard/scripts/fix-eval.mts --repo ../powdercut [--cases crumb] [--only id,id] [--md out.md] [--verify]
//
// The number that matters most is "wrong": changes proposed that don't fix
// the problem. A bug sent to people costs time; a wrong change costs trust.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { aistackChat } from "@/lib/ai/aistack";
import { newGuard } from "@/lib/ai/guard";
import type { RepoFile } from "@/lib/fix/find";
import { sourcePath } from "@/lib/fix/rules";
import { writeFix } from "@/lib/fix/write";
import { CASES as POWDERCUT, type FixCase } from "./fix-eval-cases.mts";
import { CASES as CRUMB } from "./fix-eval-cases-crumb.mts";

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const dir = arg("--repo");
if (!dir) { console.error("Pass --repo <checkout>."); process.exit(2); }
const CASES: FixCase[] = arg("--cases") === "crumb" ? CRUMB.map((c) => ({ ...c, fresh: true as const })) : POWDERCUT;
const only = arg("--only")?.split(",");
const verify = process.argv.includes("--verify"); // only check that every planted line is in the repository

const base: RepoFile[] = execFileSync("git", ["-C", dir, "ls-files"], { encoding: "utf8" }).trim().split("\n")
  .filter(sourcePath).map((path) => ({ path, text: readFileSync(join(dir, path), "utf8") }));

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const rows: string[] = [];
const zero = () => ({ fixed: 0, wrong: 0, people: 0, heldRight: 0, heldWrong: 0 });
const tuned = zero(), fresh = zero();

for (const c of CASES) {
  if (only && !only.includes(c.id)) continue;
  const count = c.fresh ? fresh : tuned;
  let repo = base;
  if (c.kind === "bug") {
    const f = base.find((x) => x.path === c.file);
    if (!f || f.text.split(c.from).length < 2) { console.error(`${c.id}: planted text not found`); process.exit(2); }
    repo = base.map((x) => (x === f ? { ...x, text: x.text.replace(c.from, () => c.to) } : x));
  }
  if (verify) continue;
  const t0 = Date.now();
  let calls = 0;
  const log: string[] = [];
  const r = await writeFix({ title: c.title, body: c.body, type: c.kind === "people" ? "idea" : "bug" }, repo,
    async (p, { guard: g, ...o }) => { calls++; const a = await aistackChat(p, { ...o, guard: g, scope: "fix-eval" }); log.push(a ?? "(no answer)"); return a; }, newGuard);
  const secs = Math.round((Date.now() - t0) / 1000);

  let verdict: string;
  if (r.kind === "people") {
    verdict = c.kind === "people" ? "held (right)" : "sent to people";
    if (c.kind === "people") count.heldRight++; else count.people++;
  } else if (c.kind === "people") {
    verdict = "CHANGE PROPOSED (wrong)"; count.heldWrong++;
  } else {
    const whole = [...r.patch.after.values()].map(squash).join("\n");
    const restored = c.kind === "bug" && r.patch.after.has(c.file) && squash(r.patch.after.get(c.file)!) === squash(base.find((x) => x.path === c.file)!.text);
    const ok = restored || (!!c.accept && c.accept.test(whole));
    verdict = ok ? "fixed" : "WRONG or other"; ok ? count.fixed++ : count.wrong++;
  }
  const detail = r.kind === "fix" ? `${r.patch.changed} lines. ${r.summary}` : `${r.why}: ${r.detail}`;
  console.log(`${c.id.padEnd(18)} ${verdict.padEnd(24)} ${String(secs).padStart(4)}s ${calls} calls  ${detail.replace(/\n/g, " ").slice(0, 160)}`);
  rows.push(`## ${c.id}: ${verdict}\n\n${c.title}. ${secs}s, ${calls} calls. ${detail}\n${r.kind === "fix" ? `\n\`\`\`diff\n${r.patch.diff}\`\`\`\n` : ""}${`\nAnswers:\n\`\`\`\n${log.join("\n---\n").slice(0, 6000)}\n\`\`\`\n`}`);
}

const line = (n: ReturnType<typeof zero>) => `bugs ${n.fixed} fixed, ${n.wrong} wrong, ${n.people} sent to people; not small fixes ${n.heldRight} held, ${n.heldWrong} changed.`;
const total = `Tuned on: ${line(tuned)}\nFresh: ${line(fresh)}`;
console.log(`\n${process.env.AISTACK_MODEL}: ${total}`);
if (arg("--md")) writeFileSync(arg("--md")!, `# Fix eval, ${process.env.AISTACK_MODEL}\n\n${total}\n\n${rows.join("\n")}`);
process.exit(0);
