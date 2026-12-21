// Writes a small code change for one request. Pure: the model call and the
// repository are passed in, so the app (lib/fix/run.ts) and the eval
// (scripts/fix-eval.mts) run the same code.
//
// The model has no tools. It picks files from a list made by code, then names
// passages and their replacements in the files it was shown. Code finds the
// passages, builds the diff and applies the limits (lib/fix/rules.ts).
// Whatever doesn't fit goes to people, with the reason.

import type { Guard } from "@/lib/ai/guard";
import { excerpt, rankFiles, type RepoFile } from "./find";
import { buildPatch, parseEdits, type Patch } from "./patch";
import { MAX_CHANGED_LINES, sensitivePath, sourcePath, type PeopleWhy } from "./rules";

export type FixChat = (prompt: string, o: { maxTokens: number; temperature: number; guard: Guard }) => Promise<string | null>;
export type FixRequest = { title: string; body: string; type: string };
export type FixResult =
  | { kind: "fix"; patch: Patch; summary: string }
  | { kind: "people"; why: PeopleWhy; detail: string };

const people = (why: PeopleWhy, detail: string): FixResult => ({ kind: "people", why, detail });

// About 7,000 tokens of code in one prompt.
const CODE_BUDGET = 24_000;
const PICK = 3;

export function pickPrompt(req: FixRequest, list: Array<{ path: string; lines: string[] }>, g: Guard): string {
  return `You find where in a codebase a customer's problem comes from.
${g.rule}

Problem (${req.type}):
${g.data(`${req.title}\n${req.body}`, 1500)}

Files, each with a few of its lines:
${list.map((c, i) => `${i + 1}. ${g.code([c.path, ...c.lines.map((l) => `   ${l}`)].join("\n"))}`).join("\n")}

Which files most likely hold the code to change? Answer with up to ${PICK} numbers, most likely first, separated by commas. Numbers only. If none fit, answer 0.`;
}

export function editPrompt(req: FixRequest, code: string, g: Guard, last?: { answer: string; problem: string }): string {
  return `You fix small bugs in a codebase. A customer reported a problem, and below is the code it most likely comes from.
${g.rule}

Problem (${req.type}):
${g.data(`${req.title}\n${req.body}`, 1500)}

Code:
${code}

First find the exact lines that cause this problem. Then answer in this format and nothing else:

VERDICT: FIX or PEOPLE
CAUSE: <one sentence: what the code does wrong>
FILE: <path>
<<<<<<< FIND
<lines copied from the file exactly, enough of them to appear only once>
=======
<the same lines with the fix>
>>>>>>> REPLACE

Rules:
- Answer VERDICT: PEOPLE, with a CAUSE line and no edit, when: the code shown doesn't cause this problem, you are not sure, it asks for a new feature or a design choice, or it needs more than ${MAX_CHANGED_LINES / 2} changed lines.
- Change as few lines as you can. Don't rename, reformat, add comments or fix anything else.
- Never remove or weaken a check, a limit or a safety step unless it is the cause of the problem.
- FIND must be copied character for character, with its indentation. Use one FIND block for each place you change.${last ? `

Your last answer could not be used:
${g.code(last.answer.slice(0, 3000))}
Problem with it: ${g.code(last.problem.slice(0, 1500))}
Answer again in the same format.` : ""}`;
}

export function checkPrompt(req: FixRequest, diff: string, cause: string, g: Guard): string {
  return `You review a small code change before a person sees it.
${g.rule}

The problem a customer reported:
${g.data(`${req.title}\n${req.body}`, 1500)}

What the author says was wrong:
${g.data(cause, 400)}

The change:
${g.code(diff)}

Would this change make the reported problem go away, without breaking something else or doing anything the customer didn't ask for?
Answer YES or NO, then one short sentence.`;
}

function showCode(files: RepoFile[], req: FixRequest, g: Guard): string {
  const text = `${req.title} ${req.body}`;
  let left = CODE_BUDGET;
  return files.map((f, i) => {
    const share = Math.floor(left / (files.length - i));
    const e = excerpt(f, text, share);
    left -= e.parts.reduce((n, p) => n + p.text.length, 0);
    return `FILE: ${f.path}${e.whole ? "" : " (parts of it)"}\n${e.parts.map((p) => `${e.whole ? "" : `From line ${p.from}:\n`}${g.code(p.text)}`).join("\n")}`;
  }).join("\n\n");
}

export async function writeFix(req: FixRequest, repo: RepoFile[], chat: FixChat, newGuard: () => Guard): Promise<FixResult> {
  const sources = repo.filter((f) => sourcePath(f.path) && f.text.length < 200_000);
  const list = rankFiles(sources, `${req.title}\n${req.body}`);
  if (list.length === 0) return people("no_code", "No file matches this request.");

  let g = newGuard();
  const picked = await chat(pickPrompt(req, list, g), { maxTokens: 40, temperature: 0, guard: g });
  if (picked === null) return people("failed", "The AI didn't answer.");
  const nums = [...new Set((picked.match(/\d+/g) ?? []).map(Number))].filter((n) => n >= 1 && n <= list.length).slice(0, PICK);
  if (nums.length === 0) return people("no_code", "No file looks like the cause.");
  // The best word match rides along when the model left it out.
  const paths = [...new Set([...nums.map((n) => list[n - 1]!.path), list[0]!.path])].slice(0, PICK);
  if (sensitivePath(paths[0]!)) return people("sensitive", paths[0]!);
  const files = paths.map((p) => sources.find((f) => f.path === p)!);
  const shown = new Map(files.map((f) => [f.path, f.text]));

  let last: { answer: string; problem: string } | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    g = newGuard();
    const answer = await chat(editPrompt(req, showCode(files, req, g), g, last), { maxTokens: 1500, temperature: 0, guard: g });
    if (answer === null) return people("failed", "The AI didn't answer.");
    const cause = (answer.match(/^\W*CAUSE\W*:\s*(.+)$/im)?.[1] ?? "").trim().slice(0, 300);
    if (/^\W*VERDICT\W*:\W*PEOPLE/im.test(answer)) return people("unsure", cause || "The AI wasn't sure of the cause.");
    const r = buildPatch(parseEdits(answer), shown);
    if (r.ok) {
      g = newGuard();
      const verdict = await chat(checkPrompt(req, r.patch.diff, cause, g), { maxTokens: 80, temperature: 0, guard: g });
      if (!/^\W*YES\b/i.test(verdict ?? "")) return people("unsure", "The second check didn't agree with the change.");
      return { kind: "fix", patch: r.patch, summary: cause };
    }
    if (!r.retry) return people(r.why, r.detail);
    last = { answer, problem: r.detail };
  }
  return people("failed", "The AI's change didn't match the code.");
}
