// The test that comes with a fix. A change nobody proved is a guess, so the
// customer's workflow runs the new test twice: it must fail without the fix and
// pass with it. This writes it: the model gives a few lines in the style of a
// test file the repository already has, and code puts them in. Pure.

import type { Guard } from "@/lib/ai/guard";
import { words, type RepoFile } from "./find";
import { unified, type Op, type Patch } from "./patch";
import { blockedPath, MAX_TEST_LINES, riskyAddition, sensitivePath, testPath, unknownNames } from "./rules";
import type { FixChat, FixRequest } from "./write";

export type NewTest = { path: string; diff: string; lines: number };

const SHOWN = 14_000;

/** The test file closest to the change: one that names the changed file first, then the one that shares its words. */
export function pickTestFile(tests: RepoFile[], patch: Patch): RepoFile | null {
  const names = patch.files.map((f) => f.split("/").pop()!.replace(/\.[^.]+$/, "").toLowerCase());
  const ext = (p: string) => p.split(".").pop()!.toLowerCase().replace(/^[mc]?[jt]sx?$/, "js");
  const said = new Set(words(patch.wide));
  const scored = tests
    .filter((t) => testPath(t.path) && !sensitivePath(t.path) && t.text.endsWith("\n") && ext(t.path) === ext(patch.files[0]!))
    .map((t) => {
      const text = t.text.toLowerCase(), path = t.path.toLowerCase();
      const own = new Set(words(t.text));
      return { t, score: names.filter((n) => path.includes(n)).length * 100 + names.filter((n) => new RegExp(`["'/.]${n.replace(/[^\w-]/g, "\\$&")}(\\.[a-z]+)?["']`).test(text)).length * 60 + [...said].filter((w) => own.has(w)).length };
    })
    .sort((a, b) => b.score - a.score);
  return scored[0]?.t ?? null;
}

function shown(text: string): string {
  if (text.length <= SHOWN) return text;
  // Its imports, and its newest tests.
  return `${text.slice(0, SHOWN / 2)}\n\n[… more tests …]\n\n${text.slice(-SHOWN / 2)}`;
}

export function testPrompt(req: FixRequest, patch: Patch, file: RepoFile, code: string, g: Guard, last?: { answer: string; problem: string }): string {
  return `A small bug was just fixed. You write one automatic test for it.
${g.rule}

What the customer reported:
${g.data(`${req.title}\n${req.body}`, 1500)}

The code before the fix:
${g.code(code)}

The fix:
${g.code(patch.wide)}

The test file ${g.code(file.path)} as it is now:
${g.code(shown(file.text))}

Answer in this format and nothing else:

VALUES: <one sentence: what the old code gives for your example, and what the fixed code gives>
<<<<<<< TEST
<one new test, in the same style as the tests in that file>
>>>>>>> END

Rules:
- The test must fail on the old code and pass on the fixed code. Take an example where the two give a different result.
- Work out the expected value from what the customer should see, step by step.
- Make small example data of your own inside the test. Don't rely on values from a file that isn't shown here.
- Call the changed code itself. Don't copy it into the test, and don't read source files.
- Use only what the test file already imports. If the changed function isn't imported there, but can be, put the import line first in the test.
- At most 15 lines. No network, no files, no clock, no random values.
- If the changed code can't be called from a test in this file, answer only: NONE${last ? `

Your last answer could not be used:
${g.code(last.answer.slice(0, 2500))}
Problem with it: ${g.code(last.problem.slice(0, 500))}
Answer again in the same format.` : ""}`;
}

export function parseTest(answer: string): string | "NONE" | null {
  const m = answer.match(/^<{5,}\s*TEST[^\n]*\n([\s\S]*?)\n>{5,}/m);
  if (m) return m[1]!.replace(/^```\w*\n|\n```\s*$/g, "").replace(/^\n+|\s+$/g, "");
  return /^\W*NONE\W*$/m.test(answer) ? "NONE" : null;
}

const ASSERTS = /\b(assert\w*|expect\w*|XCTAssert\w*|should\w*|Assert)\b|\bt\.(Error|Errorf|Fatal|Fatalf)\b|#expect/;
// What a test for a small bug has no reason to reach for.
const REACHES = /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|["'](node:)?(fs|fs\/promises|http|https|net|dns|child_process|os|vm|worker_threads)["']|\bopen\s*\(|\burllib\b|\brequests\.|\bsocket\b|\bURLSession\b|\bFileManager\b|\breadFile\w*|\bwriteFile\w*|\bimport\s*\(/;
const SKIPS = /\.(only|skip|todo|failing)\b|\bx?(it|describe|test)\.each\b.*\[\s*\]|\bxit\s*\(|\bxdescribe\s*\(|@(pytest\.mark\.)?(skip|xfail|Disabled|Ignore)/i;

/** Puts the lines into the file, as a diff that only adds. A string: why it can't. */
export function placeTest(file: RepoFile, code: string, everywhere: string): NewTest | { problem: string } {
  if (blockedPath(file.path) || !testPath(file.path)) return { problem: "That file can't take a test." };
  let add = code.split("\n").map((l) => l.trimEnd());
  // An import the file has already would be declared twice.
  const has = file.text.split("\n").filter((l) => /^\s*(import|from)\b/.test(l)).join("\n");
  add = add.filter((l) => {
    const names = l.match(/^\s*import\s+\{([^}]+)\}\s+from\b/)?.[1]?.split(",").map((n) => n.trim().split(/\s+as\s+/).pop()!).filter(Boolean);
    if (names?.length) return !names.every((n) => new RegExp(`\\b${n.replace(/\W/g, "")}\\b`).test(has));
    return !(/^\s*(import|from)\b/.test(l) && has.split("\n").some((h) => h.trim() === l.trim()));
  });
  while (add.length && !add[0]) add.shift();
  if (add.length === 0) return { problem: "The test is empty." };
  if (add.length + 1 > MAX_TEST_LINES) return { problem: `The test is longer than ${MAX_TEST_LINES} lines.` };
  const text = add.join("\n");
  if (!ASSERTS.test(text)) return { problem: "The test checks nothing." };
  if (SKIPS.test(text)) return { problem: "The test is skipped, or skips the others." };
  if (REACHES.test(text) || riskyAddition(add, file.text)) return { problem: "The test reaches for files, the network or the system." };
  if (/^(~{5,}|<{5,}|={5,}|>{5,})/m.test(text)) return { problem: "The test holds the marks of the answer." };
  const made = unknownNames(add, `${everywhere}\n${file.text}`, [file.path]);
  if (made.length) return { problem: `These names don't exist in the code: ${made.join(", ")}` };

  // At the end; in languages where tests live in a class, before its last brace.
  const lines = file.text.split("\n");
  let at = lines.length - 1; // the empty piece after the last newline
  while (at > 0 && !lines[at - 1]!.trim()) at--;
  const closes = /\.(swift|java|kt|cs|php)$/i.test(file.path) ? /^\}/ : /_spec\.rb$|\.rb$/i.test(file.path) ? /^end\b/ : null;
  if (closes) {
    if (!closes.test(lines[at - 1] ?? "")) return { problem: "There is no place for a test in that file." };
    at--;
  }
  const ops: Op[] = [
    ...lines.slice(0, at).map((l): Op => ({ t: " ", l })),
    ...["", ...add].map((l): Op => ({ t: "+", l })),
    ...lines.slice(at).map((l): Op => ({ t: " ", l })),
  ];
  return { path: file.path, diff: unified(file.path, ops, true), lines: add.length + 1 };
}

/** Null: no test file, or the model can't write one that holds. */
export async function writeTest(req: FixRequest, patch: Patch, repo: RepoFile[], everywhere: string, chat: FixChat, newGuard: () => Guard): Promise<NewTest | null> {
  const file = pickTestFile(repo.filter((f) => testPath(f.path)), patch);
  if (!file) return null;
  const before = patch.files.map((p) => repo.find((f) => f.path === p)?.text ?? "").join("\n\n");
  // A long file: the part that changes is in the fix itself, with lines around it.
  const code = before.length <= SHOWN ? before : `${before.slice(0, SHOWN / 2)}\n[…]`;
  const every = `${everywhere}\n${repo.filter((f) => testPath(f.path)).map((f) => f.text).join("\n")}`;
  let last: { answer: string; problem: string } | undefined;
  for (const temperature of [0, 0.4]) {
    const g = newGuard();
    const answer = await chat(testPrompt(req, patch, file, code, g, last), { maxTokens: 900, temperature, guard: g });
    if (answer === null) return null;
    const test = parseTest(answer);
    if (test === "NONE") return null;
    const placed = test ? placeTest(file, test, every) : { problem: "It isn't in the format." };
    if (!("problem" in placed)) return placed;
    last = { answer, problem: placed.problem };
  }
  return null;
}
