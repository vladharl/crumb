// Custom fields: a workspace's own fields on requests (items) and accounts.
// Definitions live in custom_fields; values in each row's custom_values jsonb,
// keyed by the field id (see packages/db/src/schema.ts). This module is pure
// (no db, no React) so the settings page, the thread and account cards, the
// filters and the CSV export all read and check values the same way.

import type { CustomField, CustomFieldEntity, CustomFieldType, CustomValue, CustomValues } from "@crumb/db";

export const FIELD_TYPES: Array<{ value: CustomFieldType; label: string }> = [
  { value: "select",       label: "Pick one" },
  { value: "multi_select", label: "Pick several" },
  { value: "text",         label: "Text" },
  { value: "number",       label: "Number" },
  { value: "date",         label: "Date" },
];

export const ENTITIES: Array<{ value: CustomFieldEntity; label: string }> = [
  { value: "item",    label: "Requests" },
  { value: "account", label: "Accounts" },
];

export const MAX_FIELDS_PER_ENTITY = 50;
export const MAX_OPTIONS = 100;
export const MAX_LABEL = 60;
export const MAX_OPTION = 60;
export const MAX_TEXT = 500;

export type FieldDef = Pick<CustomField, "id" | "label" | "type" | "options">;

export const isFieldType = (v: unknown): v is CustomFieldType =>
  typeof v === "string" && FIELD_TYPES.some((t) => t.value === v);
export const isEntity = (v: unknown): v is CustomFieldEntity =>
  v === "item" || v === "account";
export const hasOptions = (t: CustomFieldType) => t === "select" || t === "multi_select";

/** Trimmed, de-duplicated (case-insensitive) choices, at most MAX_OPTIONS. */
export function cleanOptions(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of raw) {
    const o = r.replace(/\s+/g, " ").trim().slice(0, MAX_OPTION);
    const k = o.toLowerCase();
    if (!o || seen.has(k)) continue;
    seen.add(k);
    out.push(o);
    if (out.length >= MAX_OPTIONS) break;
  }
  return out;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Check a value against its field and return the stored form, or null for
 * "clear it". Throws Error("bad_value") on a value the field can't hold.
 * Empty input (blank string, empty list) means clear.
 */
export function coerceValue(field: FieldDef, input: unknown): CustomValue | null {
  if (input === null || input === undefined) return null;
  switch (field.type) {
    case "text": {
      const s = String(input).trim();
      return s ? s.slice(0, MAX_TEXT) : null;
    }
    case "number": {
      if (typeof input === "string" && !input.trim()) return null;
      const n = typeof input === "number" ? input : Number(String(input).replace(/[,_\s]/g, ""));
      if (!Number.isFinite(n)) throw new Error("bad_value");
      return n;
    }
    case "date": {
      const s = String(input).trim();
      if (!s) return null;
      if (!DATE_RE.test(s) || Number.isNaN(Date.parse(s))) throw new Error("bad_value");
      return s;
    }
    case "select": {
      const s = String(input).trim();
      if (!s) return null;
      const hit = field.options.find((o) => o.toLowerCase() === s.toLowerCase());
      if (!hit) throw new Error("bad_value");
      return hit;
    }
    case "multi_select": {
      const list = Array.isArray(input) ? input.map(String) : String(input).split(/[;,]/);
      const picked: string[] = [];
      for (const raw of list) {
        const s = raw.trim();
        if (!s) continue;
        const hit = field.options.find((o) => o.toLowerCase() === s.toLowerCase());
        if (!hit) throw new Error("bad_value");
        if (!picked.includes(hit)) picked.push(hit);
      }
      // Keep the options' order, so the same picks always read the same.
      picked.sort((a, b) => field.options.indexOf(a) - field.options.indexOf(b));
      return picked.length ? picked : null;
    }
  }
}

/** Set or clear one field in a values map, returning a new map. */
export function withValue(values: CustomValues, fieldId: string, value: CustomValue | null): CustomValues {
  const next = { ...values };
  if (value === null) delete next[fieldId];
  else next[fieldId] = value;
  return next;
}

/** The value as people read it, or "" when unset. Dates stay ISO (sortable, unambiguous). */
export function displayValue(field: FieldDef, value: CustomValue | undefined): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.join(", ");
  if (field.type === "number" && typeof value === "number") return value.toLocaleString("en-US");
  return String(value);
}

/**
 * Drop values whose field is gone or whose choice was removed, so a field
 * edit never leaves a value the UI can't show. Returns the same object when
 * nothing changed.
 */
export function pruneValues(fields: FieldDef[], values: CustomValues): CustomValues {
  const byId = new Map(fields.map((f) => [f.id, f]));
  let changed = false;
  const out: CustomValues = {};
  for (const [id, v] of Object.entries(values ?? {})) {
    const f = byId.get(id);
    if (!f) { changed = true; continue; }
    if (f.type === "select" && !f.options.includes(String(v))) { changed = true; continue; }
    if (f.type === "multi_select") {
      const kept = (Array.isArray(v) ? v : []).filter((o) => f.options.includes(o));
      if (kept.length !== (Array.isArray(v) ? v.length : 0)) changed = true;
      if (kept.length) out[id] = kept;
      continue;
    }
    out[id] = v;
  }
  return changed ? out : values;
}

/** CSV-safe column heading for a field. */
export const csvHeading = (field: FieldDef) => field.label;
