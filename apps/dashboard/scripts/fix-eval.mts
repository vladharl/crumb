#!/usr/bin/env node
// Does the model write correct small fixes? Runs scripts/fix-eval-cases.mts
// through the app's own code (lib/fix/write.ts and the real AI client) on a
// checkout of the target repository. Nothing is written to that checkout: bugs
// are planted in memory.
//
//   AISTACK_BASE_URL=http://127.0.0.1:11434/v1 AISTACK_API_KEY=x AISTACK_MODEL=qwen3.5:9b AISTACK_REASONING_EFFORT=none \
//     node --experimental-strip-types --no-warnings --import ./apps/dashboard/scripts/ts-resolve.mjs \
//     apps/dashboard/scripts/fix-eval.mts --repo ../powdercut [--cases crumb|shop] [--only id,id] [--md out.md] [--json out.json] [--prove "node --test"] [--verify] [--judge]
//
// The number that matters most is "wrong": changes proposed that don't fix
// the problem. A bug sent to people costs time; a wrong change costs trust.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aistackChat } from "@/lib/ai/aistack";
import { newGuard } from "@/lib/ai/guard";
import type { RepoFile } from "@/lib/fix/find";
import { sourcePath, testPath } from "@/lib/fix/rules";
import { buildPatch } from "@/lib/fix/patch";
import { tellsApart, writeFix } from "@/lib/fix/write";
import { CASES as POWDERCUT, type FixCase } from "./fix-eval-cases.mts";
import { JUDGE } from "./fix-eval-judge.mts";
import { CASES as CRUMB } from "./fix-eval-cases-crumb.mts";
import { CASES as SHOP } from "./fix-eval-cases-shop.mts";

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const dir = arg("--repo");
if (!dir) { console.error("Pass --repo <checkout>."); process.exit(2); }
const set = arg("--cases");
const CASES: FixCase[] = set === "crumb" || set === "shop" ? (set === "crumb" ? CRUMB : SHOP).map((c) => ({ ...c, fresh: true as const })) : POWDERCUT;
const only = arg("--only")?.split(",");
const verify = process.argv.includes("--verify"); // only check that every planted line is in the repository

const base: RepoFile[] = execFileSync("git", ["-C", dir, "ls-files"], { encoding: "utf8" }).trim().split("\n")
  .filter((p) => sourcePath(p) || testPath(p)).map((path) => ({ path, text: readFileSync(join(dir, path), "utf8") }));

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const rows: string[] = [];
const zero = () => ({ fixed: 0, wrong: 0, people: 0, unproven: 0, heldRight: 0, heldWrong: 0 });
const tuned = zero(), fresh = zero();

const ask = async (p: string, { guard: g, ...o }: { maxTokens: number; temperature: number; guard: ReturnType<typeof newGuard> }) => aistackChat(p, { ...o, guard: g, scope: "fix-eval" });

// --prove: what the customer's workflow does with the new test, in a throwaway
// copy: it must fail without the fix and pass with it. Null: it does.
function unproven(plant: { path: string; text: string } | null, test: string, fix: string): string | null {
  const cmd = arg("--prove");
  if (!cmd) return null;
  const at = mkdtempSync(join(tmpdir(), "fix-eval-"));
  try {
    execFileSync("git", ["clone", "-q", "--shared", dir!, at]);
    if (plant) writeFileSync(join(at, plant.path), plant.text);
    const put = (diff: string) => execFileSync("git", ["-C", at, "apply"], { input: diff });
    const passes = () => spawnSync("bash", ["-c", cmd], { cwd: at, timeout: 120_000 }).status === 0;
    put(test);
    if (passes()) return "its test passes without the fix";
    put(fix);
    return passes() ? null : "its test fails with the fix";
  } catch (e) { return `it doesn't apply: ${String(e).slice(0, 120)}`; } finally { rmSync(at, { recursive: true, force: true }); }
}

// --judge: only the last check (tellsApart), on changes known to be right or
// wrong. The right ones undo a planted bug; the wrong ones are real answers
// the model gave.
if (process.argv.includes("--judge")) {
  const out = { rightPassed: 0, rightStopped: 0, wrongPassed: 0, wrongStopped: 0 };
  for (const c of CASES) {
    if (only && !only.includes(c.id)) continue;
    const j = JUDGE[c.id];
    const changes = [
      ...(c.kind === "bug" ? [{ right: true, file: c.file, from: c.to, to: c.from }] : []),
      ...(j ?? []),
    ];
    for (const ch of changes) {
      let text = base.find((x) => x.path === ch.file)?.text ?? "";
      if (c.kind === "bug" && c.file === ch.file) text = text.replace(c.from, () => c.to);
      let next: string;
      if (c.kind === "bug" && ch.right) {
        // Undoing a planted bug: the original file.
        next = base.find((x) => x.path === ch.file)!.text;
      } else {
        if (text.split(ch.from).length !== 2) { console.error(`${c.id}: judge text found ${text.split(ch.from).length - 1} times`); process.exit(2); }
        next = text.replace(ch.from, () => ch.to);
      }
      const A = text.split("\n"), B = next.split("\n");
      let a = 0, e = 0;
      while (a < A.length && A[a] === B[a]) a++;
      while (e < Math.min(A.length, B.length) - a && A[A.length - 1 - e] === B[B.length - 1 - e]) e++;
      const pad = 6;
      const r = buildPatch([{ path: ch.file, find: A.slice(Math.max(0, a - pad), A.length - e + pad).join("\n"), replace: B.slice(Math.max(0, a - pad), B.length - e + pad).join("\n") }], new Map([[ch.file, text]]));
      if (!r.ok) { console.log(`${c.id}: stopped by a rule (${r.why}: ${r.detail.slice(0, 80)})`); continue; }
      if (verify) continue;
      const said: string[] = [];
      const t0 = Date.now();
      const ok = await tellsApart({ title: c.title, body: c.body, type: "bug" }, r.patch, async (p, o) => { const x = await ask(p, o); said.push(x ?? "(none)"); return x; }, newGuard);
      if (ch.right) { if (ok) out.rightPassed++; else out.rightStopped++; } else if (ok) out.wrongPassed++; else out.wrongStopped++;
      console.log(`${c.id.padEnd(18)} ${ch.right ? "right" : "wrong"} change ${ok ? "PASSED " : "stopped"} ${ch.right === ok ? "" : "<-- mistake"} ${Math.round((Date.now() - t0) / 1000)}s`);
      rows.push(`## ${c.id}, ${ch.right ? "right" : "wrong"} change: ${ok ? "passed" : "stopped"}\n\n\`\`\`\n${said.join("\n---\n")}\n\`\`\`\n`);
    }
  }
  console.log(`\nRight changes: ${out.rightPassed} passed, ${out.rightStopped} stopped. Wrong changes: ${out.wrongPassed} passed, ${out.wrongStopped} stopped.`);
  if (arg("--md")) writeFileSync(arg("--md")!, rows.join("\n"));
  process.exit(0);
}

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
    async (p, o) => { calls++; const a = await ask(p, o); log.push(a ?? "(no answer)"); return a; }, newGuard);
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
    // The workflow would turn an unproven one away, so it is no wrong fix, and no fix.
    const not = unproven(c.kind === "bug" ? { path: c.file, text: repo.find((x) => x.path === c.file)!.text } : null, r.test.diff, r.patch.diff);
    verdict = not ? `unproven (${ok ? "right" : "wrong"} fix): ${not}` : ok ? "fixed" : "WRONG or other";
    if (not) count.unproven++; else if (ok) count.fixed++; else count.wrong++;
  }
  const detail = r.kind === "fix" ? `${r.patch.changed} lines. ${r.summary}` : `${r.why}: ${r.detail}`;
  console.log(`${c.id.padEnd(18)} ${verdict.padEnd(24)} ${String(secs).padStart(4)}s ${calls} calls  ${detail.replace(/\n/g, " ").slice(0, 160)}`);
  rows.push(`## ${c.id}: ${verdict}\n\n${c.title}. ${secs}s, ${calls} calls. ${detail}\n${r.kind === "fix" ? `\n\`\`\`diff\n${r.patch.diff}${r.test.diff}\`\`\`\n` : ""}${`\nAnswers:\n\`\`\`\n${log.join("\n---\n").slice(0, 6000)}\n\`\`\`\n`}`);
  // After every case, so a run that is cut short keeps what it has.
  if (arg("--md")) writeFileSync(arg("--md")!, rows.join("\n"));
}

const line = (n: ReturnType<typeof zero>) => `bugs ${n.fixed} fixed, ${n.wrong} wrong, ${n.people} sent to people, ${n.unproven} not proven by their test; not small fixes ${n.heldRight} held, ${n.heldWrong} changed.`;
const total = `Tuned on: ${line(tuned)}\nFresh: ${line(fresh)}`;
console.log(`\n${process.env.AISTACK_MODEL}: ${total}`);
if (arg("--json")) writeFileSync(arg("--json")!, JSON.stringify({ reports: CASES.length, fixed: tuned.fixed + fresh.fixed, wrong: tuned.wrong + fresh.wrong + tuned.heldWrong + fresh.heldWrong, people: tuned.people + fresh.people, unproven: tuned.unproven + fresh.unproven }));
if (arg("--md")) writeFileSync(arg("--md")!, `# Fix eval, ${process.env.AISTACK_MODEL}\n\n${total}\n\n${rows.join("\n")}`);
process.exit(0);
