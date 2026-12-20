/**
 * Configurable scoring: a workspace can rank requests by its own formula next
 * to the built-in revenue priority (lib/priority), which stays the default.
 *
 * A formula is plain arithmetic over named inputs and custom number fields:
 *
 *   reach * impact * fallback([Confidence], 1) / fallback([Effort], 1)
 *
 * Numbers, + - * / ^, parentheses, the functions below, the variables in
 * VARIABLES and [Field label] for a custom number field (the request's own
 * field first, then the account's). A missing field value, or a division by
 * zero, makes the result "not scored" (NaN); fallback(x, d) gives d instead.
 *
 * The parser builds a small tree and never calls eval, so a formula can only
 * read the inputs it is given. Pure module, shared by the inbox, the thread and
 * the settings preview.
 */

export type ScoringPreset = "revenue" | "rice" | "custom";
export type ScoringConfig = { preset: ScoringPreset; name?: string; formula?: string };

export const DEFAULT_SCORING: ScoringConfig = { preset: "revenue" };
export const RICE_FORMULA = "reach * impact * fallback([Confidence], 1) / fallback([Effort], 1)";
export const FORMULA_MAX = 400;
export const NAME_MAX = 24;

/** Inputs that carry dollars: roles without arr.view never see a score that uses them. */
export const REVENUE_VARIABLES = new Set(["arr", "pipeline", "won"]);

export const VARIABLES: Array<{ name: string; about: string }> = [
  { name: "arr", about: "ARR at stake, dollars" },
  { name: "pipeline", about: "Open pipeline on linked deals, dollars" },
  { name: "won", about: "Won deals, dollars" },
  { name: "reach", about: "Accounts asking" },
  { name: "impact", about: "Severity: 0.5 low, 1 medium or unset, 2 high, 3 critical" },
  { name: "severity", about: "Severity: 0 unset, 1 low to 4 critical" },
  { name: "wait", about: "Days the customer has waited on you" },
  { name: "renews", about: "Days to the soonest renewal (999 if none)" },
  { name: "age", about: "Days since the request came in" },
];
const VARIABLE_NAMES = new Set(VARIABLES.map(v => v.name));

const FUNCTIONS: Record<string, { args: [number, number]; fn: (...a: number[]) => number }> = {
  min: { args: [2, 8], fn: (...a) => Math.min(...a) },
  max: { args: [2, 8], fn: (...a) => Math.max(...a) },
  log: { args: [1, 1], fn: a => (a > 0 ? Math.log10(a) : 0) },
  sqrt: { args: [1, 1], fn: a => (a >= 0 ? Math.sqrt(a) : NaN) },
  abs: { args: [1, 1], fn: a => Math.abs(a) },
  round: { args: [1, 1], fn: a => Math.round(a) },
  fallback: { args: [2, 2], fn: (a, d) => (Number.isFinite(a) ? a : d) },
};

type Node =
  | { k: "num"; v: number }
  | { k: "var"; name: string }
  | { k: "field"; label: string }
  | { k: "neg"; a: Node }
  | { k: "bin"; op: "+" | "-" | "*" | "/" | "^"; a: Node; b: Node }
  | { k: "call"; name: string; args: Node[] };

export type Compiled = {
  ok: true;
  tree: Node;
  /** Variables and field labels the formula reads. */
  variables: string[];
  fields: string[];
  usesRevenue: boolean;
};
export type CompileError = { ok: false; error: string };

type Tok = { t: "num"; v: number } | { t: "id"; v: string } | { t: "field"; v: string } | { t: "op"; v: string };

function tokenize(src: string): Tok[] | string {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      const m = /^(?:\d+\.?\d*|\.\d+)/.exec(src.slice(i));
      if (!m) return `Bad number at ${i + 1}`;
      out.push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ t: "id", v: m[0].toLowerCase() });
      i += m[0].length;
      continue;
    }
    if (c === "[") {
      const end = src.indexOf("]", i);
      if (end < 0) return "A [field] is not closed";
      const label = src.slice(i + 1, end).trim();
      if (!label) return "Empty [field]";
      out.push({ t: "field", v: label });
      i = end + 1;
      continue;
    }
    if ("+-*/^(),".includes(c)) { out.push({ t: "op", v: c }); i++; continue; }
    return `Unexpected "${c}"`;
  }
  return out;
}

/** Parse a formula. Field labels are checked against `fieldLabels` when given. */
export function compileFormula(src: string, fieldLabels?: string[]): Compiled | CompileError {
  const text = src.trim();
  if (!text) return { ok: false, error: "Write a formula" };
  if (text.length > FORMULA_MAX) return { ok: false, error: `Keep it under ${FORMULA_MAX} characters` };
  const lexed = tokenize(text);
  if (typeof lexed === "string") return { ok: false, error: lexed };
  const toks: Tok[] = lexed;
  let p = 0;
  const variables = new Set<string>();
  const fields = new Set<string>();
  const known = fieldLabels ? new Map(fieldLabels.map(l => [l.toLowerCase(), l])) : null;

  const peek = () => toks[p];
  const isOp = (v: string) => { const t = toks[p]; return t?.t === "op" && t.v === v; };
  const fail = (e: string): never => { throw new Error(e); };

  function primary(): Node {
    const t = toks[p++];
    if (!t) return fail("The formula ends too early");
    if (t.t === "num") return { k: "num", v: t.v };
    if (t.t === "field") {
      let label = t.v;
      if (known) {
        const hit = known.get(label.toLowerCase());
        if (!hit) fail(`No custom number field named "${label}"`);
        label = hit!;
      }
      fields.add(label);
      return { k: "field", label };
    }
    if (t.t === "op" && t.v === "(") {
      const n = expr();
      if (!isOp(")")) fail("A ( is not closed");
      p++;
      return n;
    }
    if (t.t === "op" && t.v === "-") return { k: "neg", a: power() };
    if (t.t === "id") {
      if (isOp("(")) {
        const f = FUNCTIONS[t.v];
        if (!f) fail(`Unknown function "${t.v}"`);
        p++;
        const args: Node[] = [];
        if (!isOp(")")) {
          for (;;) {
            args.push(expr());
            if (isOp(",")) { p++; continue; }
            break;
          }
        }
        if (!isOp(")")) fail(`${t.v}( is not closed`);
        p++;
        if (args.length < f.args[0] || args.length > f.args[1]) {
          fail(f.args[0] === f.args[1] ? `${t.v} takes ${f.args[0]} value${f.args[0] === 1 ? "" : "s"}` : `${t.v} takes ${f.args[0]} to ${f.args[1]} values`);
        }
        return { k: "call", name: t.v, args };
      }
      if (!VARIABLE_NAMES.has(t.v)) fail(`Unknown name "${t.v}". Put a custom field in [brackets]`);
      variables.add(t.v);
      return { k: "var", name: t.v };
    }
    return fail(`Unexpected "${t.v}"`);
  }
  // ^ binds tighter than unary minus on its left operand and is right-associative.
  function power(): Node {
    const a = primary();
    if (isOp("^")) { p++; return { k: "bin", op: "^", a, b: unary() }; }
    return a;
  }
  function unary(): Node {
    if (isOp("-")) { p++; return { k: "neg", a: unary() }; }
    if (isOp("+")) { p++; return unary(); }
    return power();
  }
  function term(): Node {
    let a = unary();
    while (isOp("*") || isOp("/")) {
      const op = (toks[p++] as { v: "*" | "/" }).v;
      a = { k: "bin", op, a, b: unary() };
    }
    return a;
  }
  function expr(): Node {
    let a = term();
    while (isOp("+") || isOp("-")) {
      const op = (toks[p++] as { v: "+" | "-" }).v;
      a = { k: "bin", op, a, b: term() };
    }
    return a;
  }

  try {
    const tree = expr();
    if (peek()) fail(`Unexpected "${(peek() as { v: string | number }).v}"`);
    const vars = [...variables];
    return { ok: true, tree, variables: vars, fields: [...fields], usesRevenue: vars.some(v => REVENUE_VARIABLES.has(v)) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** The values one request gives a formula. Missing fields are left out. */
export type ScoreInputs = {
  vars: Record<string, number>;
  /** Custom number field values by label (request fields win over account fields). */
  fields: Record<string, number>;
};

export function evaluate(tree: Node, input: ScoreInputs): number {
  switch (tree.k) {
    case "num": return tree.v;
    case "var": return input.vars[tree.name] ?? NaN;
    case "field": return input.fields[tree.label] ?? NaN;
    case "neg": return -evaluate(tree.a, input);
    case "call": return FUNCTIONS[tree.name].fn(...tree.args.map(a => evaluate(a, input)));
    case "bin": {
      const a = evaluate(tree.a, input);
      const b = evaluate(tree.b, input);
      switch (tree.op) {
        case "+": return a + b;
        case "-": return a - b;
        case "*": return a * b;
        case "/": return b === 0 ? NaN : a / b;
        case "^": return a ** b;
      }
    }
  }
}

const IMPACT: Record<string, number> = { low: 0.5, medium: 1, high: 2, critical: 3 };
const SEVERITY: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 };
const DAY = 86_400_000;

export type RowForScore = {
  arrAtStakeCents: number;
  reachAccounts: number;
  aiSeverity: string | null;
  createdAtIso: string;
  pipeline: { pipelineOpenArrCents: number; pipelineWonArrCents: number; nextRenewalMs: number | null };
  itemFields: Record<string, unknown>;
  accountFields: Record<string, unknown>;
};

/** Field ids for each [label] the formula may read. */
export type ScoreField = { id: string; label: string; entity: "item" | "account" };

export function scoreInputs(row: RowForScore, waitDays: number, fieldDefs: ScoreField[], now: number): ScoreInputs {
  const fields: Record<string, number> = {};
  // Account fields first so a request field with the same label wins.
  for (const entity of ["account", "item"] as const) {
    const values = entity === "item" ? row.itemFields : row.accountFields;
    for (const f of fieldDefs) {
      if (f.entity !== entity) continue;
      const v = values[f.id];
      if (typeof v === "number" && Number.isFinite(v)) fields[f.label] = v;
    }
  }
  const renewMs = row.pipeline.nextRenewalMs;
  return {
    vars: {
      arr: Math.max(0, row.arrAtStakeCents) / 100,
      pipeline: row.pipeline.pipelineOpenArrCents / 100,
      won: row.pipeline.pipelineWonArrCents / 100,
      reach: row.reachAccounts,
      impact: IMPACT[row.aiSeverity ?? ""] ?? 1,
      severity: SEVERITY[row.aiSeverity ?? ""] ?? 0,
      wait: Math.max(0, Math.floor(waitDays)),
      renews: renewMs == null ? 999 : Math.max(0, Math.ceil((renewMs - now) / DAY)),
      age: Math.max(0, Math.floor((now - new Date(row.createdAtIso).getTime()) / DAY)),
    },
    fields,
  };
}

/** Resolve a stored config to a formula and label, or null for the revenue default. */
export function activeFormula(config: ScoringConfig | null | undefined): { name: string; formula: string } | null {
  if (!config || config.preset === "revenue") return null;
  if (config.preset === "rice") return { name: "RICE", formula: RICE_FORMULA };
  const formula = config.formula?.trim();
  if (!formula) return null;
  return { name: config.name?.trim() || "Score", formula };
}

/** "1,240", "12.5", "0.42". NaN reads as "not scored". */
export function formatScore(n: number): string {
  if (!Number.isFinite(n)) return "not scored";
  const abs = Math.abs(n);
  if (abs >= 1000) return Math.round(n).toLocaleString("en-US");
  if (abs >= 10) return (Math.round(n * 10) / 10).toString();
  return (Math.round(n * 100) / 100).toString();
}

/** Descending by score; not-scored rows go last. */
export function byScoreDesc(a: number, b: number): number {
  const fa = Number.isFinite(a), fb = Number.isFinite(b);
  if (fa && fb) return b - a;
  return fa ? -1 : fb ? 1 : 0;
}
