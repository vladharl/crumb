// Filters on who is asking: the account's ARR band and the workspace's own
// pick-one and pick-several fields (on accounts or on requests). Pure, so the
// inbox (client side) and the server views read the URL and match rows the
// same way.
//
// URL form: `arr=<band>`, `cohort=<cohort id>` (the requester is in that
// product analytics cohort) and one `cf.<field id>=<choice>` per field filter.
// The choice NOT_SET matches rows where the field is empty.

import type { CustomValue, CustomValues } from "@crumb/db";
import type { FieldDef } from "./custom-fields";

export const ARR_BANDS = [
  { value: "lt10k",     label: "Under $10k",      min: 0,           max: 10_000_00 },
  { value: "10k-50k",   label: "$10k to $50k",    min: 10_000_00,   max: 50_000_00 },
  { value: "50k-250k",  label: "$50k to $250k",   min: 50_000_00,   max: 250_000_00 },
  { value: "250k-1m",   label: "$250k to $1M",    min: 250_000_00,  max: 1_000_000_00 },
  { value: "1m+",       label: "$1M and up",      min: 1_000_000_00, max: Infinity },
] as const;
export type ArrBand = (typeof ARR_BANDS)[number]["value"];

export const NOT_SET = "__unset";
const FIELD_PREFIX = "cf.";
const MAX_FIELD_FILTERS = 10;
const ID_RE = /^[0-9a-f-]{36}$/i;

export type AccountFilters = {
  arr: ArrBand | null;
  /** A product analytics cohort the requester must be in (cohorts.id). */
  cohort?: string | null;
  /** field id -> chosen option (or NOT_SET), in id order. */
  fields: Record<string, string>;
};

export const EMPTY_ACCOUNT_FILTERS: AccountFilters = { arr: null, fields: {} };

/** Fields a view can filter on: the pick-one and pick-several ones. */
export const filterable = (f: FieldDef) => f.type === "select" || f.type === "multi_select";

export function readAccountFilters(p: URLSearchParams): AccountFilters {
  const arrRaw = p.get("arr");
  const arr = ARR_BANDS.find(b => b.value === arrRaw)?.value ?? null;
  const fields: Record<string, string> = {};
  const keys = [...p.keys()].filter(k => k.startsWith(FIELD_PREFIX)).sort();
  for (const k of keys) {
    const id = k.slice(FIELD_PREFIX.length);
    const v = p.get(k);
    if (!ID_RE.test(id) || !v || v.length > 100) continue;
    if (Object.keys(fields).length >= MAX_FIELD_FILTERS) break;
    fields[id.toLowerCase()] = v;
  }
  const cohort = p.get("cohort");
  return { arr, ...(cohort && ID_RE.test(cohort) ? { cohort: cohort.toLowerCase() } : {}), fields };
}

/** `params` with the account filters written in (sorted, so saved views compare equal). */
export function withAccountFilters(params: URLSearchParams, f: AccountFilters): URLSearchParams {
  const out = new URLSearchParams(params);
  out.delete("arr");
  out.delete("cohort");
  for (const k of [...out.keys()]) if (k.startsWith(FIELD_PREFIX)) out.delete(k);
  if (f.arr) out.set("arr", f.arr);
  if (f.cohort) out.set("cohort", f.cohort);
  for (const id of Object.keys(f.fields).sort()) out.set(FIELD_PREFIX + id, f.fields[id]!);
  return out;
}

/** A field filter set to `value`, or dropped when value is null. */
export function withFieldFilter(f: AccountFilters, id: string, value: string | null): AccountFilters {
  const fields = { ...f.fields };
  if (value === null) delete fields[id];
  else fields[id] = value;
  return { ...f, fields };
}

export function inArrBand(arrCents: number, band: ArrBand): boolean {
  const b = ARR_BANDS.find(x => x.value === band);
  return !!b && arrCents >= b.min && arrCents < b.max;
}

function valueHas(v: CustomValue | undefined, choice: string): boolean {
  if (choice === NOT_SET) return v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
  if (Array.isArray(v)) return v.includes(choice);
  return v === choice;
}

/**
 * Whether a row passes. A field id is looked up in the account's values,
 * then the request's (ids are unique across both). A filter on a field the
 * workspace no longer has is ignored, so an old link still opens. So is a
 * cohort that is gone (`known` holds field and cohort ids).
 */
export function matchesAccountFilters(
  row: { accountArrCents: number; accountFields: CustomValues; itemFields?: CustomValues; cohorts?: readonly string[] },
  f: AccountFilters,
  known?: ReadonlySet<string>,
): boolean {
  if (f.arr && !inArrBand(row.accountArrCents, f.arr)) return false;
  if (f.cohort && (!known || known.has(f.cohort)) && !(row.cohorts ?? []).includes(f.cohort)) return false;
  for (const [id, choice] of Object.entries(f.fields)) {
    if (known && !known.has(id)) continue;
    const v = id in row.accountFields ? row.accountFields[id] : row.itemFields?.[id];
    if (!valueHas(v, choice)) return false;
  }
  return true;
}

export const hasAccountFilters = (f: AccountFilters) => f.arr !== null || !!f.cohort || Object.keys(f.fields).length > 0;
