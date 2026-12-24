// The filter behind the roadmap and the inbox: conditions joined by "and" or
// "or", with one level of groups. Pure and client-safe, so the pages, the
// saved views and the tests read, match and describe a filter the same way.
//
// URL form: `f=` with compact JSON, {"j":"and","c":[["stage","is",["now"]],
// {"j":"or","c":[…]}]}. Everything in it is checked on the way in.

import { formatDate } from "@/lib/timefmt";
import { withinDays } from "@/lib/pipeline";

export type Join = "and" | "or";
export type Value = string[] | string | number | null;
export type Cond = { f: string; op: string; v: Value };
export type Group = { join: Join; of: Cond[] };
export type Query = { join: Join; of: Array<Cond | Group> };

export const EMPTY: Query = { join: "and", of: [] };
export const isGroup = (x: Cond | Group): x is Group => "of" in x;

/** In a pick: the person looking, and rows with nothing set. */
export const ME = "me";
export const NONE = "__none";

export type Kind = "pick" | "money" | "number" | "date" | "days" | "yes" | "text";
export type Field = {
  id: string;
  /** The heading it sits under in the field menu. */
  group: string;
  label: string;
  kind: Kind;
  options?: ReadonlyArray<{ value: string; label: string }>;
  /** Shows or ranks by ARR, so it is off for a role that can't see ARR. */
  arr?: boolean;
};

type Op = { value: string; label: string; needs: "picks" | "number" | "day" | "text" | null };
const OPS: Record<Kind, readonly Op[]> = {
  pick: [{ value: "is", label: "is", needs: "picks" }, { value: "not", label: "is not", needs: "picks" }],
  money: [
    { value: "over", label: "more than", needs: "number" }, { value: "min", label: "at least", needs: "number" },
    { value: "under", label: "less than", needs: "number" },
  ],
  number: [
    { value: "over", label: "more than", needs: "number" }, { value: "min", label: "at least", needs: "number" },
    { value: "under", label: "less than", needs: "number" },
  ],
  date: [
    { value: "before", label: "before", needs: "day" }, { value: "after", label: "after", needs: "day" },
    { value: "in", label: "within", needs: "number" }, { value: "late", label: "is late", needs: null },
    { value: "none", label: "is not set", needs: null },
  ],
  days: [{ value: "in", label: "within", needs: "number" }],
  yes: [{ value: "is", label: "is yes", needs: null }, { value: "not", label: "is no", needs: null }],
  text: [{ value: "has", label: "mentions", needs: "text" }],
};
export const opsFor = (k: Kind) => OPS[k];
export const opOf = (k: Kind, op: string) => OPS[k].find(o => o.value === op);
/** A number that counts days, not a plain one or dollars. */
export const countsDays = (k: Kind, op: string) => (k === "days" || k === "date") && op === "in";
export const DAY_WINDOWS = [7, 30, 60, 90, 180] as const;

const EMPTY_VALUE = { picks: [], number: null, day: "", text: "" } as const;
/** A fresh condition on `field`. */
export const newCond = (field: Field): Cond => withOp({ f: field.id, op: "", v: null }, field, OPS[field.kind][0]!.value);
/** `c` with another operator. Its value stays when the new one takes the same kind. */
export function withOp(c: Cond, field: Field, op: string): Cond {
  const [was, now] = [opOf(field.kind, c.op), opOf(field.kind, op)!];
  const days = countsDays(field.kind, op);
  if (was && was.needs === now.needs && days === countsDays(field.kind, c.op)) return { ...c, op };
  if (days) return { ...c, op, v: 90 };
  const v = now.needs ? EMPTY_VALUE[now.needs] : null;
  return { ...c, op, v: Array.isArray(v) ? [] : (v as Value) };
}

const conds = (q: Query): Cond[] => q.of.flatMap(p => (isGroup(p) ? p.of : [p]));

/** Says something: a known field and operator, with a value when it takes one. */
function full(c: Cond, field: Field | undefined): boolean {
  const op = field && opOf(field.kind, c.op);
  if (!op) return false;
  if (op.needs === "picks") return Array.isArray(c.v) && c.v.length > 0;
  if (op.needs === "number") return typeof c.v === "number";
  if (op.needs === "day" || op.needs === "text") return typeof c.v === "string" && c.v.trim() !== "";
  return true;
}

/** `q` with only the conditions `keep` lets through, and no empty groups. */
function sift(q: Query, keep: (c: Cond) => boolean): Query {
  const of: Query["of"] = [];
  for (const p of q.of) {
    if (!isGroup(p)) { if (keep(p)) of.push(p); continue; }
    const rows = p.of.filter(keep);
    if (rows.length) of.push({ ...p, of: rows });
  }
  return { join: q.join, of };
}

/** `q` without the rows still waiting for a value, which is how it is kept and compared. */
export const tidy = (q: Query): Query => sift(q, c => (Array.isArray(c.v) ? c.v.length > 0 : typeof c.v === "string" ? c.v.trim() !== "" : c.v !== null || !NUMERIC.has(c.op)));
const NUMERIC: ReadonlySet<string> = new Set(["over", "min", "under", "in"]);

/**
 * What a filter does for this person. A half-made condition, or one on a field
 * the workspace no longer has, does nothing. A role that can't see ARR gets the
 * filter without its ARR conditions, and `skippedArr` says so.
 */
export function active(q: Query, fields: readonly Field[], arrHidden = false): { q: Query; count: number; skippedArr: boolean } {
  const by = new Map(fields.map(f => [f.id, f]));
  const whole = sift(q, c => full(c, by.get(c.f)));
  const mine = arrHidden ? sift(whole, c => !by.get(c.f)!.arr) : whole;
  const count = conds(mine).length;
  return { q: mine, count, skippedArr: count < conds(whole).length };
}

/** A row's value for a field: picks for "pick", cents for "money", a day (YYYY-MM-DD) for "date", epoch ms for "days". */
export type Read<T> = (row: T, field: string) => string[] | number | string | boolean | null;

const DAY = 86_400_000;
const today = (now: number) => new Date(now).toISOString().slice(0, 10);

function test(c: Cond, kind: Kind, val: ReturnType<Read<unknown>>, ctx: { meId: string; now: number; late: boolean }): boolean {
  switch (kind) {
    case "pick": {
      const has = Array.isArray(val) ? val : [];
      const hit = (c.v as string[]).some(v => (v === NONE ? has.length === 0 : has.includes(v === ME ? ctx.meId : v)));
      return c.op === "is" ? hit : !hit;
    }
    case "money":
    case "number": {
      if (typeof val !== "number") return false;
      const n = (c.v as number) * (kind === "money" ? 100 : 1);
      return c.op === "over" ? val > n : c.op === "min" ? val >= n : val < n;
    }
    case "date": {
      const day = typeof val === "string" && val ? val : null;
      if (c.op === "none") return day === null;
      if (c.op === "late") return ctx.late;
      if (day === null) return false;
      if (c.op === "before") return day < (c.v as string);
      if (c.op === "after") return day > (c.v as string);
      return day >= today(ctx.now) && day <= today(ctx.now + (c.v as number) * DAY);
    }
    case "days": return typeof val === "number" && withinDays(val, c.v as number, ctx.now);
    case "yes": return (val === true) === (c.op === "is");
    case "text": return typeof val === "string" && val.toLowerCase().includes((c.v as string).trim().toLowerCase());
  }
}

/** Whether a row passes `q` (from active()). `late` says whether its date has passed, which a shipped item's never has. */
export function matches<T>(row: T, q: Query, fields: readonly Field[], read: Read<T>, ctx: { meId: string; now: number; late?: (row: T) => boolean }): boolean {
  const kinds = new Map(fields.map(f => [f.id, f.kind]));
  const one = (c: Cond) => {
    const kind = kinds.get(c.f);
    return !kind || test(c, kind, read(row, c.f), { meId: ctx.meId, now: ctx.now, late: ctx.late?.(row) ?? false });
  };
  const all = <P,>(join: Join, parts: P[], pass: (p: P) => boolean) => parts.length === 0 || (join === "and" ? parts.every(pass) : parts.some(pass));
  return all(q.join, q.of, p => (isGroup(p) ? all(p.join, p.of, one) : one(p)));
}

// ─── in words ────────────────────────────────────────────────

/** Dollars as people write them: "$500k", "$1.3M", "$1,250". */
export function money(n: number): string {
  if (n >= 1_000_000 && n % 100_000 === 0) return `$${n / 1_000_000}M`;
  if (n >= 1000 && n % 1000 === 0) return `$${n / 1000}k`;
  return `$${n.toLocaleString("en-US")}`;
}
/** "$500k", "1.3m", "500,000" → dollars, or null. */
export function readMoney(s: string): number | null {
  const m = s.trim().replace(/[$,\s]/g, "").match(/^(\d+(?:\.\d+)?)([km])?$/i);
  if (!m) return null;
  const n = Math.round(Number(m[1]) * (m[2] ? (m[2].toLowerCase() === "k" ? 1000 : 1_000_000) : 1));
  return Number.isSafeInteger(n * 100) ? n : null;
}

function say(c: Cond, field: Field): string {
  const op = opOf(field.kind, c.op)!;
  const head = `${field.label} ${op.label}`;
  if (op.needs === "picks") {
    const names = (c.v as string[]).map(v => field.options?.find(o => o.value === v)?.label ?? "something deleted");
    return `${head} ${names.length > 3 ? `${names.slice(0, 2).join(", ")} or ${names.length - 2} more` : names.join(" or ")}`;
  }
  if (op.needs === "number") return `${head} ${countsDays(field.kind, c.op) ? `${c.v} days` : field.kind === "money" ? money(c.v as number) : c.v}`;
  if (op.needs === "day") return `${head} ${formatDate(c.v as string, { utc: true, year: true })}`;
  if (op.needs === "text") return `${head} “${(c.v as string).trim()}”`;
  return head;
}

/** The filter as one sentence, or "" with no filter on. */
export function describe(q: Query, fields: readonly Field[]): string {
  const by = new Map(fields.map(f => [f.id, f]));
  const line = (join: Join, parts: string[]) => parts.join(` ${join} `);
  return line(q.join, q.of.map(p => {
    if (!isGroup(p)) return say(p, by.get(p.f)!);
    const s = line(p.join, p.of.map(c => say(c, by.get(c.f)!)));
    return p.of.length > 1 && q.of.length > 1 ? `(${s})` : s;
  }));
}

// ─── in the URL ──────────────────────────────────────────────

const MAX_CONDS = 30;
const MAX_PICKS = 50;
const MAX_TEXT = 100;
export const MAX_FILTER = 6000;

const ALL_OPS: ReadonlySet<string> = new Set(Object.values(OPS).flat().map(o => o.value));

function readValue(v: unknown): Value | undefined {
  if (v === undefined || v === null) return null;
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 && Number.isSafeInteger(Math.round(v * 100)) ? v : undefined;
  if (typeof v === "string") return v.length <= MAX_TEXT ? v : undefined;
  if (Array.isArray(v) && v.length <= MAX_PICKS && v.every(x => typeof x === "string" && x.length > 0 && x.length <= MAX_TEXT)) return [...new Set(v as string[])];
  return undefined;
}
function readCond(x: unknown): Cond | null {
  if (!Array.isArray(x) || typeof x[0] !== "string" || !/^[\w.-]{1,64}$/.test(x[0]) || !ALL_OPS.has(x[1] as string)) return null;
  const v = readValue(x[2]);
  return v === undefined ? null : { f: x[0], op: x[1] as string, v };
}
const readJoin = (x: unknown): Join => (x === "or" ? "or" : "and");
type Raw = { j?: unknown; c?: unknown };
const isRaw = (x: unknown): x is Raw => !!x && typeof x === "object" && !Array.isArray(x);

/** The filter in a `f=` value. Junk is dropped, so a cut or hand-edited link still opens. */
export function parseFilter(s: string | null): Query {
  if (!s || s.length > MAX_FILTER) return EMPTY;
  let raw: unknown;
  try { raw = JSON.parse(s); } catch { return EMPTY; }
  if (!isRaw(raw) || !Array.isArray(raw.c)) return EMPTY;
  let left = MAX_CONDS;
  const of: Query["of"] = [];
  for (const p of raw.c) {
    if (left <= 0) break;
    if (isRaw(p)) {
      const rows = (Array.isArray(p.c) ? p.c : []).map(readCond).filter((c): c is Cond => c !== null).slice(0, left);
      left -= rows.length;
      if (rows.length) of.push({ join: readJoin(p.j), of: rows });
    } else {
      const c = readCond(p);
      if (c) { of.push(c); left--; }
    }
  }
  return of.length ? { join: of.length > 1 ? readJoin(raw.j) : "and", of } : EMPTY;
}

/** The `f=` value for `q`, or "" with nothing in it. */
export function writeFilter(raw: Query): string {
  const q = tidy(raw);
  const cond = (c: Cond) => (c.v === null ? [c.f, c.op] : [c.f, c.op, c.v]);
  const of = q.of;
  if (!of.length) return "";
  return JSON.stringify({ j: of.length > 1 ? q.join : "and", c: of.map(p => (isGroup(p) ? { j: p.of.length > 1 ? p.join : "and", c: p.of.map(cond) } : cond(p))) });
}
export const canAdd = (q: Query) => conds(q).length < MAX_CONDS;
