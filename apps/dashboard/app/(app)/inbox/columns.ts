import type { FieldDef } from "@/lib/custom-fields";
import { displayValue } from "@/lib/custom-fields";
import { formatArr } from "@/lib/priority";
import { formatScore } from "@/lib/scoring";
import type { ClientScoring } from "@/lib/scoring-config";
import { formatDate } from "@/lib/timefmt";
import type { ViewRow } from "./view";
import { DEFAULT_COLUMNS, TYPE_OPTIONS, type SortMode } from "./view-query";

// The columns of the inbox table: which ones this workspace has, what a request
// says in each, and which ones the list can be sorted by. The picked ones are
// part of the view (`cols` in the URL, view-query.ts), so a saved view keeps
// them. Pure: the table, the sort on the server and the MCP tools share it.

type Opt = { value: string; label: string };
export type Column = {
  id: string;
  label: string;
  /** Its width in px, or the least it takes when it grows. */
  width: number;
  grow?: boolean;
  /** Amounts and numbers line up at the right. */
  end?: boolean;
  /** The sort its heading turns on. */
  sort?: SortMode;
  /** Names for the ids it holds. */
  names?: Opt[];
  /** The workspace's own field behind it. */
  field?: FieldDef;
};

const SEVERITY: Record<string, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };

/** Room for a heading and its arrow, within reason: a longer one is cut short. */
const headWidth = (label: string, least: number) => Math.min(180, Math.max(least, label.length * 8 + 24));

/** Every column this workspace and role can show, in the order the table has them. */
export function inboxColumns(l: {
  scoring: ClientScoring | null; arrHidden: boolean; pipeline: boolean; severity: boolean; tags: boolean;
  teams: Opt[]; lines: Opt[]; accountFields: FieldDef[]; itemFields: FieldDef[];
}): Column[] {
  const out: Column[] = [
    { id: "customer", label: "Customer", width: 150, grow: true },
    ...(l.arrHidden ? [] : [{ id: "arr", label: "ARR", width: 72, end: true, sort: "arr" } as Column]),
    ...(l.scoring ? [{ id: "score", label: l.scoring.name, width: headWidth(l.scoring.name, 76), end: true, sort: "score" } as Column] : []),
    ...(l.arrHidden || !l.pipeline ? [] : [{ id: "pipeline", label: "Open pipeline", width: 132, end: true, sort: "pipeline" } as Column]),
    { id: "reach", label: "Customers asking", width: 152, end: true, sort: "reach" },
    { id: "item", label: "Roadmap item", width: 140 },
    { id: "type", label: "Type", width: 76 },
    ...(l.severity ? [{ id: "severity", label: "Severity", width: 76 }] : []),
    { id: "status", label: "Status", width: 110 },
    { id: "owner", label: "Owner", width: 60 },
    ...(l.teams.length ? [{ id: "team", label: "Team", width: 110, names: l.teams }] : []),
    ...(l.lines.length ? [{ id: "product", label: "Product", width: 120, names: l.lines }] : []),
    ...(l.tags ? [{ id: "tags", label: "Tags", width: 130 }] : []),
    ...(l.pipeline ? [{ id: "renewal", label: "Renewal", width: 96, sort: "renewal" } as Column] : []),
  ];
  const own = [...l.accountFields.map(f => ({ f, of: "customer" })), ...l.itemFields.map(f => ({ f, of: "request" }))];
  for (const { f, of } of own) {
    // Two things with one name say whose they are.
    const taken = out.some(c => c.label.toLowerCase() === f.label.toLowerCase()) || own.some(x => x.f !== f && x.f.label.toLowerCase() === f.label.toLowerCase());
    out.push({
      id: `cf.${f.id}`, label: taken ? `${f.label} (${of})` : f.label, field: { id: f.id, label: f.label, type: f.type, options: [] },
      width: headWidth(f.label, f.type === "number" || f.type === "date" ? 90 : 130), end: f.type === "number",
      ...(f.type === "number" || f.type === "date" ? { sort: `cf.${f.id}` as SortMode } : {}),
    });
  }
  out.push({ id: "created", label: "Created", width: 92 }, { id: "due", label: "Due or last message", width: 100 });
  return out;
}

/** The columns a view shows. One that is gone, or that this role can't see, is left out. */
export const shownColumns = (all: readonly Column[], cols: readonly string[] | null): Column[] =>
  all.filter(c => (cols ?? DEFAULT_COLUMNS).includes(c.id));

/** What a request says in a column, or null for nothing. Amounts are in cents, moments in epoch ms. */
export function valueOf(r: ViewRow, c: Pick<Column, "id" | "names">, score: ((r: ViewRow) => number) | null): string | number | string[] | null {
  const named = (id: string | null | undefined) => c.names?.find(n => n.value === id)?.label ?? null;
  switch (c.id) {
    case "customer": return r.accountName;
    // No ARR set is not an ARR of zero.
    case "arr": return r.arrAtStakeCents > 0 ? r.arrAtStakeCents : null;
    case "score": { const n = score?.(r) ?? NaN; return Number.isFinite(n) ? n : null; }
    case "pipeline": return r.pipeline.pipelineOpenArrCents > 0 ? r.pipeline.pipelineOpenArrCents : null;
    case "reach": return r.reachAccounts;
    case "type": return TYPE_OPTIONS.find(o => o.value === r.type)?.label ?? r.type;
    case "severity": return r.aiSeverity ? SEVERITY[r.aiSeverity] ?? null : null;
    case "team": return named(r.queueId);
    case "product": return named(r.lineId);
    case "tags": return r.tags.length ? r.tags : null;
    case "renewal": return r.pipeline.nextRenewalMs;
    case "created": return new Date(r.createdAtIso).getTime();
    default: {
      if (!c.id.startsWith("cf.")) return null;
      const id = c.id.slice(3);
      const v = id in r.accountFields ? r.accountFields[id] : r.itemFields[id];
      return v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length) ? null : v;
    }
  }
}

/** The value as the table writes it, "" for nothing. */
export function columnText(r: ViewRow, c: Column, score: ((r: ViewRow) => number) | null, nowMs: number): string {
  const v = valueOf(r, c, score);
  if (v === null) return "";
  if (c.field) return c.field.type === "date" ? formatDate(String(v), { now: new Date(nowMs), utc: true }) : displayValue(c.field, v);
  if (c.id === "arr" || c.id === "pipeline") return formatArr(v as number);
  if (c.id === "score") return formatScore(v as number);
  if (c.id === "renewal" || c.id === "created") return formatDate(new Date(v as number), { now: new Date(nowMs), utc: c.id === "renewal" });
  return Array.isArray(v) ? v.join(", ") : String(v);
}

/** What a column sort compares, or null to go last. */
export function sortValue(r: ViewRow, sort: SortMode, score: ((r: ViewRow) => number) | null): number | null {
  const v = valueOf(r, { id: sort }, score);
  if (typeof v === "number") return v;
  const at = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isNaN(at) ? null : at;
}

const GAP = 14, SIDES = 36, CHECK = 28, REQUEST = 220, ACTIONS = 62;

/** The table's tracks for picked columns, the width under which it scrolls sideways, and the lines of the phone's card. */
export function gridOf(cols: readonly Column[]): { columns: string; minWidth: number; card: string } {
  const has = (...ids: string[]) => cols.some(c => ids.includes(c.id));
  return {
    card: ['"check title title actions"', has("customer") && '"check acct acct acct"', '"check extra extra extra"', has("status", "due") && '"check status status activity"'].filter(Boolean).join(" "),
    columns: [`${CHECK}px`, `minmax(${REQUEST}px, 1.8fr)`, ...cols.map(c => (c.grow ? `minmax(${c.width}px, 1fr)` : `${c.width}px`)), `${ACTIONS}px`].join(" "),
    minWidth: CHECK + REQUEST + ACTIONS + SIDES + cols.reduce((n, c) => n + c.width, 0) + GAP * (cols.length + 2),
  };
}
