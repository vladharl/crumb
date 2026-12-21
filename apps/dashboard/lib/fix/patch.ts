// Turning the model's edits into a checked diff. The model never writes a diff
// or touches a file: it names a passage and its replacement, and this module
// finds the passage (it must be there exactly once), swaps it and writes the
// unified diff that people read and git applies.

import { blockedPath, MAX_CHANGED_LINES, MAX_FILES, removesCheck, riskyAddition, sensitivePath, type PeopleWhy } from "./rules";

export type Edit = { path: string; find: string; replace: string };

// FILE: path, then one or more FIND / REPLACE blocks.
export function parseEdits(answer: string): Edit[] {
  const edits: Edit[] = [];
  let path = "";
  let mode: "" | "find" | "replace" = "";
  let find: string[] = [];
  let replace: string[] = [];
  for (const line of answer.split("\n")) {
    if (mode === "" ) {
      const f = line.match(/^\W*FILE\W*:\s*`?([^\s`]+)`?/i);
      if (f) path = f[1]!;
      else if (/^<{5,}\s*FIND/i.test(line)) { mode = "find"; find = []; replace = []; }
    } else if (mode === "find") {
      if (/^={5,}\s*$/.test(line)) mode = "replace"; else find.push(line);
    } else if (/^>{5,}/.test(line)) {
      if (path) edits.push({ path, find: find.join("\n"), replace: replace.join("\n") });
      mode = "";
    } else replace.push(line);
  }
  return edits;
}

// How two lines compare: the AI client turns dashes into commas in every
// answer (lib/ai/aistack noEmDash), and models trim trailing spaces.
const loose = (l: string) => l.replace(/[ \t]*[—–][ \t]*/g, ", ").replace(/\s+$/, "");

type Op = { t: " " | "-" | "+"; l: string };

function diffLines(a: string[], b: string[]): Op[] {
  const n = a.length, m = b.length;
  const w = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) w[i]![j] = a[i] === b[j] ? w[i + 1]![j + 1]! + 1 : Math.max(w[i + 1]![j]!, w[i]![j + 1]!);
  const ops: Op[] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { ops.push({ t: " ", l: a[i]! }); i++; j++; }
    else if (i < n && (j === m || w[i + 1]![j]! >= w[i]![j + 1]!)) ops.push({ t: "-", l: a[i++]! });
    else ops.push({ t: "+", l: b[j++]! });
  }
  return ops;
}

// A file's lines, and where one passage sits in them. The passage may be
// indented differently from the file as long as every line is off by the same
// amount; the replacement then moves with it.
function locate(lines: string[], find: string[]): { at: number; indent: string } | "missing" | "twice" {
  const hits: Array<{ at: number; indent: string }> = [];
  const first = find.findIndex((l) => l.trim());
  for (let i = 0; i + find.length <= lines.length; i++) {
    if (find.every((l, k) => loose(l) === loose(lines[i + k]!))) hits.push({ at: i, indent: "" });
  }
  if (hits.length === 0 && first >= 0) {
    for (let i = 0; i + find.length <= lines.length; i++) {
      const have = lines[i + first]!;
      const want = find[first]!;
      const pad = have.length - have.trimStart().length - (want.length - want.trimStart().length);
      if (pad <= 0) continue;
      const indent = have.slice(0, pad);
      if (find.every((l, k) => (l.trim() ? loose(indent + l) === loose(lines[i + k]!) : !lines[i + k]!.trim()))) hits.push({ at: i, indent });
    }
  }
  return hits.length === 0 ? "missing" : hits.length > 1 ? "twice" : hits[0]!;
}

export type Patch = {
  diff: string;
  // The same change with more of the code around it, for the second check.
  wide: string;
  files: string[];
  changed: number;
  after: Map<string, string>;
  // Which lines of the old file each change replaces, as [from, to).
  spots: Array<{ path: string; from: number; to: number }>;
  added: string[];
};
export type PatchResult = { ok: true; patch: Patch } | { ok: false; why: PeopleWhy; detail: string; retry: boolean };

// The part of the file that looks most like a passage that isn't in it, so a
// second try can copy the real lines.
function closest(lines: string[], find: string[]): string {
  const words = (l: string) => new Set(l.match(/\w+/g) ?? []);
  const wanted = find.map(words).filter((w) => w.size > 1);
  let best = 0, at = -1;
  lines.forEach((l, i) => {
    const have = words(l);
    for (const w of wanted) {
      const score = [...w].filter((x) => have.has(x)).length / Math.max(w.size, have.size);
      if (score > best) { best = score; at = i; }
    }
  });
  return best < 0.5 ? "" : `\nThe closest lines in the file are:\n${lines.slice(Math.max(0, at - 5), at + 6).join("\n")}`;
}

const bad = (detail: string): PatchResult => ({ ok: false, why: "failed", detail, retry: true });

// `files`: only the files the model was shown. An edit to anything else is refused.
export function buildPatch(edits: Edit[], files: Map<string, string>): PatchResult {
  if (edits.length === 0) return bad("No edit was given.");
  const byFile = new Map<string, Edit[]>();
  for (const e of edits) byFile.set(e.path, [...(byFile.get(e.path) ?? []), e]);

  let diff = "";
  let wide = "";
  let changed = 0;
  const where: Patch["spots"] = [];
  const allAdded: string[] = [];
  const after = new Map<string, string>();
  for (const [path, list] of byFile) {
    const text = files.get(path);
    if (text === undefined) return bad(`${path} is not one of the files shown.`);
    if (blockedPath(path) || sensitivePath(path)) return { ok: false, why: "sensitive", detail: path, retry: false };
    const lines = text.split("\n");
    const spots: Array<{ at: number; len: number; ops: Op[] }> = [];
    for (const e of list) {
      const find = e.find.split("\n");
      while (find.length && !find[0]!.trim()) find.shift();
      while (find.length && !find[find.length - 1]!.trim()) find.pop();
      if (find.length === 0) return bad(`A FIND block for ${path} is empty.`);
      const hit = locate(lines, find);
      if (hit === "missing") return bad(`This FIND text is not in ${path}. Copy it from the file exactly:\n${e.find}${closest(lines, find)}`);
      if (hit === "twice") return bad(`This FIND text is in ${path} more than once. Include more lines around it:\n${e.find}`);
      const old = lines.slice(hit.at, hit.at + find.length);
      const next = (e.replace.trim() ? e.replace.replace(/^\n+|\n+$/g, "").split("\n") : [])
        .map((l) => (l.trim() ? hit.indent + l : l))
        // A line the model only copied keeps the file's own characters.
        .map((l) => old.find((o) => loose(o) === loose(l)) ?? l);
      spots.push({ at: hit.at, len: find.length, ops: diffLines(old, next) });
    }
    spots.sort((a, b) => a.at - b.at);
    if (spots.some((s, i) => i > 0 && s.at < spots[i - 1]!.at + spots[i - 1]!.len)) return bad(`Two edits to ${path} overlap.`);

    const ops: Op[] = [];
    let at = 0;
    for (const s of spots) {
      for (; at < s.at; at++) ops.push({ t: " ", l: lines[at]! });
      ops.push(...s.ops);
      at += s.len;
    }
    for (; at < lines.length; at++) ops.push({ t: " ", l: lines[at]! });

    const added = ops.filter((o) => o.t === "+").map((o) => o.l);
    const gone = ops.filter((o) => o.t === "-").map((o) => o.l);
    const removed = gone.length;
    if (added.length + removed === 0) return bad(`The edit to ${path} changes nothing.`);
    if (riskyAddition(added, text)) return { ok: false, why: "sensitive", detail: path, retry: false };
    if (removesCheck(gone, added)) return { ok: false, why: "sensitive", detail: `It removes a check in ${path}.`, retry: false };
    changed += added.length + removed;
    allAdded.push(...added);
    for (const s of spots) {
      let line = s.at;
      let from = -1, to = -1;
      for (const o of s.ops) {
        if (o.t !== " ") { if (from < 0) from = line; to = line; }
        if (o.t !== "+") line++;
        if (o.t === "-") to = line;
      }
      if (from >= 0) where.push({ path, from, to });
    }
    after.set(path, ops.filter((o) => o.t !== "-").map((o) => o.l).join("\n"));
    diff += unified(path, ops, text.endsWith("\n"));
    wide += unified(path, ops, text.endsWith("\n"), 14);
  }
  if (byFile.size > MAX_FILES || changed > MAX_CHANGED_LINES) {
    return { ok: false, why: "too_big", detail: `${changed} lines in ${byFile.size} ${byFile.size === 1 ? "file" : "files"}`, retry: false };
  }
  return { ok: true, patch: { diff, wide, files: [...byFile.keys()], changed, after, spots: where, added: allAdded } };
}

const tokens = (lines: string[]) => new Set(lines.join(" ").match(/\w+|[^\s\w]+/g) ?? []);

// Two answers to the same request that change the same place in much the same
// way. Right answers to a small bug come out nearly the same twice; made-up
// ones rarely do.
export function sameFix(a: Patch, b: Patch): boolean {
  if (!a.spots.some((x) => b.spots.some((y) => x.path === y.path && x.from <= y.to + 1 && y.from <= x.to + 1))) return false;
  const x = tokens(a.added), y = tokens(b.added);
  const both = [...x].filter((t) => y.has(t)).length;
  return x.size + y.size === 0 || both / (x.size + y.size - both) >= 0.6;
}

function unified(path: string, all: Op[], newlineAtEnd: boolean, C = 3): string {
  // split("\n") leaves an empty last element when the file ends in a newline:
  // it is not a line.
  const ops = newlineAtEnd ? all.slice(0, -1) : all.slice();
  // Without one, the last line of each side carries git's marker. A kept line
  // that ends only one side is written as removed and added again.
  const lastOf = (side: "-" | "+") => ops.reduce((last, o, k) => (o.t === " " || o.t === side ? k : last), -1);
  if (!newlineAtEnd) {
    const kept = Math.min(lastOf("-"), lastOf("+"));
    if (kept >= 0 && lastOf("-") !== lastOf("+") && ops[kept]!.t === " ") {
      ops.splice(kept, 1, { t: "-", l: ops[kept]!.l }, { t: "+", l: ops[kept]!.l });
    }
  }
  const bare = newlineAtEnd ? [] : [lastOf("-"), lastOf("+")];
  const out = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`];
  let i = 0, a = 1, b = 1;
  while (i < ops.length) {
    if (ops[i]!.t === " ") { i++; a++; b++; continue; }
    const from = Math.max(0, i - C);
    let end = i;
    for (let k = i; k < ops.length && k - end <= C * 2; k++) if (ops[k]!.t !== " ") end = k;
    const to = Math.min(ops.length, end + C + 1);
    const hunk = ops.slice(from, to);
    const aFrom = a - (i - from), bFrom = b - (i - from);
    const na = hunk.filter((o) => o.t !== "+").length, nb = hunk.filter((o) => o.t !== "-").length;
    out.push(`@@ -${na ? aFrom : aFrom - 1},${na} +${nb ? bFrom : bFrom - 1},${nb} @@`);
    hunk.forEach((o, k) => {
      out.push(o.t + o.l);
      if (bare.includes(from + k)) out.push("\\ No newline at end of file");
    });
    for (; i < to; i++) { if (ops[i]!.t !== "+") a++; if (ops[i]!.t !== "-") b++; }
  }
  return out.join("\n") + "\n";
}
