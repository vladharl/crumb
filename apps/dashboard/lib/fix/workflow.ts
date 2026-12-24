// Is the fix workflow in a customer's repository still ours? Everything the
// guardrails rest on is in that file (public/crumb-fix.yml): size limits, the
// security scan, no secrets near the new code. The team's own parts sit between
// "crumb:yours" and "crumb:end"; the rest must match what Crumb ships. Pure.

import { createHash } from "node:crypto";

export type WorkflowState = "ok" | "changed" | "secrets" | "unpinned";

const OPEN = "# crumb:yours", CLOSE = "# crumb:end";

const lines = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd());
const isComment = (l: string) => /^\s*#/.test(l);

// What may stand at the top of each part, in order: the settings, where the
// tests run, and the steps before them (a list, so no keys). Anything else, such
// as another shell or a variable that every job reads, would reach past the part.
const KEYS = [/^(TEST|CHECK|DEPLOY|HEALTH|WATCH_MINUTES):/, /^(runs-on|timeout-minutes|services|env|container):/, /^-\s/];

/** The file without the team's parts, comments and empty lines, and those parts. Null: the marks don't add up. */
export function splitWorkflow(text: string): { ours: string; theirs: string[] } | null {
  const ours: string[] = [], theirs: string[] = [];
  let part = -1;
  let open = -1; // how far the open mark is indented
  for (const l of lines(text)) {
    const mark = l.trim();
    if (mark === OPEN) {
      if (open >= 0) return null;
      open = l.length - mark.length;
      if (++part >= KEYS.length) return null;
      ours.push(l);
    } else if (mark === CLOSE) {
      if (open !== l.length - mark.length) return null;
      open = -1;
      ours.push(l);
    } else if (!l || isComment(l)) continue;
    // A line further out would close the block it is in and could add a job.
    else if (open >= 0) {
      const at = l.search(/\S/);
      if (at < open || /^\s*\t/.test(l) || (at === open && !KEYS[part]!.test(mark))) return null;
      theirs.push(l);
    } else ours.push(l);
  }
  return open >= 0 ? null : { ours: ours.join("\n"), theirs };
}

export const workflowPrint = (text: string): string | null => {
  const s = splitWorkflow(text);
  return s && createHash("sha256").update(s.ours).digest("hex");
};

// The print of public/crumb-fix.yml. tests/unit/fix-workflow.test.ts fails with
// the new value when that file changes; teams then have to copy it again.
export const WORKFLOW_PRINT = "9e589bf66ea1ee7e16ed943bd829083ad03ac25d9a8b4f592ddc32be87657e1e";

// What the team's parts may not hold: the new code runs beside them.
const POWER = /\bsecrets\b|\bpermissions\b\s*["']?\s*:|github\s*\.\s*token|github\s*\[|toJSON\s*\(\s*github|GITHUB_TOKEN|\bcontinue-on-error\b|\bid-token\b/i;

export function checkWorkflow(text: string): WorkflowState {
  const s = splitWorkflow(text);
  if (!s || workflowPrint(text) !== WORKFLOW_PRINT) return "changed";
  if (s.theirs.some((l) => POWER.test(l))) return "secrets";
  for (const l of s.theirs) {
    const uses = l.match(/^\s*(?:-\s*)?["']?uses["']?\s*:\s*["']?([^\s"'#]+)/)?.[1];
    // Part of this repository, or an exact commit or image.
    if (uses && !uses.startsWith("./") && !/@[0-9a-f]{40}$/.test(uses) && !/^docker:\/\/.+@sha256:[0-9a-f]{64}$/.test(uses)) return "unpinned";
    if (!uses && /\buses["']?\s*:/.test(l)) return "unpinned"; // written in a way this can't read
  }
  return "ok";
}

/** Did the team fill in what shipping needs? The workflow refuses to ship without it. */
export function canShip(text: string): boolean {
  const theirs = splitWorkflow(text)?.theirs ?? [];
  return ["CHECK", "DEPLOY", "HEALTH"].every((k) => theirs.some((l) => new RegExp(`^\\s*${k}:\\s*(?!""|''|#)\\S`).test(l)));
}
