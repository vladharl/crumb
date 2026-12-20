// Bulk account attributes: ARR and custom-field values for many accounts at
// once, from a CSV, a JSON array or NDJSON (one JSON object per line). Used by
// the Accounts > Import attributes page and POST /api/v1/accounts/attributes.
// Pure (no db): parsing and planning are unit-tested; account-attributes-db
// reads the accounts and writes the plan.
//
// A record names its account by `id` (Crumb's), by `crm_id` (the id the CRM
// sync stored) or by `name` (case-insensitive), in that order. `arr` is in
// dollars. Every other key is a custom field, by its label (case-insensitive)
// or its id. A key that is left out keeps its value; an empty value clears it.

import type { CustomValue, CustomValues } from "@crumb/db";
import { parseCsv } from "./csv";
import { coerceValue, withValue, type FieldDef } from "./custom-fields";

export const MAX_RECORDS = 5000;
const RESERVED = new Set(["id", "crm_id", "name", "arr", "arr_cents", "fields", "parent", "level"]);
export const LEVELS = ["parent", "account", "location"] as const;

export type AttrRecord = {
  /** 1-based line (CSV: data row after the header; JSON: array index + 1). */
  line: number;
  id?: string;
  crmId?: string;
  name?: string;
  /** Dollars as given, or null to set ARR to 0. Undefined keeps it. */
  arr?: unknown;
  arrCents?: unknown;
  /** The parent account's name, id or crm_id; "" clears it. Undefined keeps it. */
  parent?: string;
  /** parent | account | location. Undefined keeps it. */
  level?: string;
  /** Field key (label or id) -> raw value. */
  fields: Record<string, unknown>;
};

export type Parsed = { records: AttrRecord[]; error?: string };

const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

function fromObject(o: Record<string, unknown>, line: number): AttrRecord {
  const rec: AttrRecord = { line, fields: {} };
  for (const [k, v] of Object.entries(o)) {
    const key = k.trim().toLowerCase();
    if (key === "id") rec.id = str(v) || undefined;
    else if (key === "crm_id") rec.crmId = str(v) || undefined;
    else if (key === "name") rec.name = str(v) || undefined;
    else if (key === "arr") rec.arr = v;
    else if (key === "arr_cents") rec.arrCents = v;
    else if (key === "parent") rec.parent = str(v);
    else if (key === "level") rec.level = str(v).toLowerCase() || undefined;
    else if (key === "fields" && v && typeof v === "object" && !Array.isArray(v)) {
      for (const [fk, fv] of Object.entries(v as Record<string, unknown>)) rec.fields[fk] = fv;
    } else if (!RESERVED.has(key)) rec.fields[k.trim()] = v;
  }
  return rec;
}

/** Records from CSV (with a header row), a JSON array, or NDJSON. */
export function parseAttributeRecords(text: string): Parsed {
  const t = text.replace(/^\uFEFF/, "").trim();
  if (!t) return { records: [], error: "Nothing to import." };
  let objects: Array<Record<string, unknown>> | null = null;
  if (t.startsWith("[")) {
    try {
      const v = JSON.parse(t);
      if (!Array.isArray(v)) return { records: [], error: "Expected a JSON array of objects." };
      objects = v;
    } catch { return { records: [], error: "That JSON doesn't parse." }; }
  } else if (t.startsWith("{")) {
    objects = [];
    const lines = t.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]!.trim();
      if (!l) continue;
      try { objects.push(JSON.parse(l)); } catch { return { records: [], error: `Line ${i + 1} isn't valid JSON.` }; }
    }
  }
  if (objects) {
    if (objects.length > MAX_RECORDS) return { records: [], error: `Too many records (max ${MAX_RECORDS} per import).` };
    const bad = objects.findIndex((o) => !o || typeof o !== "object" || Array.isArray(o));
    if (bad >= 0) return { records: [], error: `Record ${bad + 1} isn't an object.` };
    return { records: objects.map((o, i) => fromObject(o, i + 1)) };
  }
  const rows = parseCsv(t);
  if (rows.length < 2) return { records: [], error: "A CSV needs a header row and at least one data row." };
  if (rows.length - 1 > MAX_RECORDS) return { records: [], error: `Too many rows (max ${MAX_RECORDS} per import).` };
  const head = rows[0]!.map((h) => h.trim());
  return {
    records: rows.slice(1).map((r, i) => {
      const o: Record<string, unknown> = {};
      head.forEach((h, c) => { if (h) o[h] = r[c] ?? ""; });
      return fromObject(o, i + 1);
    }),
  };
}

/** ARR in cents from a record, null to leave it, or throws "bad_arr". */
export function arrCentsOf(rec: AttrRecord): number | null {
  const raw = rec.arrCents !== undefined ? rec.arrCents : rec.arr;
  if (raw === undefined) return null;
  if (raw === null || (typeof raw === "string" && raw.trim() === "")) return 0;
  const n = typeof raw === "number" ? raw : Number(String(raw).replace(/[$,_\s]/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > 1e13) throw new Error("bad_arr");
  return rec.arrCents !== undefined ? Math.round(n) : Math.round(n * 100);
}

export type Planned =
  | { line: number; ok: true; arrCents: number | null; values: CustomValues; changed: string[] }
  | { line: number; ok: false; error: string };

/** Field keys no field answers to, for one warning at the top. */
export function unknownKeys(records: AttrRecord[], fields: FieldDef[]): string[] {
  const known = new Set(fields.flatMap((f) => [f.id.toLowerCase(), f.label.toLowerCase()]));
  const out = new Set<string>();
  for (const r of records) for (const k of Object.keys(r.fields)) if (!known.has(k.toLowerCase())) out.add(k);
  return [...out];
}

/**
 * What a record changes on its account: the new ARR (or null to keep it) and
 * the merged custom values, with the labels of what changed. A value that a
 * field can't hold fails the whole record, so a row is applied in full or
 * not at all.
 */
export function planRecord(rec: AttrRecord, fields: FieldDef[], current: { arrCents: number; values: CustomValues }): Planned {
  let arrCents: number | null;
  try { arrCents = arrCentsOf(rec); } catch { return { line: rec.line, ok: false, error: "ARR must be a number of dollars." }; }
  const changed: string[] = [];
  if (arrCents !== null && arrCents !== current.arrCents) changed.push("ARR");
  else arrCents = null;
  const byKey = new Map<string, FieldDef>();
  for (const f of fields) { byKey.set(f.id.toLowerCase(), f); byKey.set(f.label.toLowerCase(), f); }
  let values = current.values;
  for (const [k, raw] of Object.entries(rec.fields)) {
    const f = byKey.get(k.toLowerCase());
    if (!f) continue;
    let v: CustomValue | null;
    try { v = coerceValue(f, raw); } catch {
      const hint = f.type === "select" || f.type === "multi_select" ? ` Choices: ${f.options.join(", ")}.` : "";
      return { line: rec.line, ok: false, error: `"${String(raw)}" doesn't fit ${f.label}.${hint}` };
    }
    if (JSON.stringify(values[f.id] ?? null) === JSON.stringify(v)) continue;
    values = withValue(values, f.id, v);
    changed.push(f.label);
  }
  return { line: rec.line, ok: true, arrCents, values, changed };
}
