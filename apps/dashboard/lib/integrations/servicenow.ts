import "server-only";
import type { TrackerConfig } from "@crumb/db";
import { open } from "@/lib/crypto-at-rest";
import { TrackerAuthError } from "./trackers";

// ServiceNow over the Table API, with Basic auth for an integration user that
// can read and write the chosen table. Docs:
//   https://www.servicenow.com/docs/r/api-reference/rest-apis/c_TableAPI.html
// Records are read with sysparm_display_value=all, so state comes back as
// both its value and its label.

export type SnConfig = NonNullable<TrackerConfig["servicenow"]>;
type Cat = "todo" | "doing" | "done" | "canceled";

// Tables a request can become. The admin picks one; any table the user can
// write works through the API, these are the common ones.
// prefix: ServiceNow's default number prefix for the table, so a pasted
// number (INC0010001) finds its table.
export const SN_TABLES: Array<{ id: string; label: string; prefix: string }> = [
  { id: "rm_enhancement", label: "Enhancement", prefix: "ENHC" },
  { id: "rm_story", label: "Story", prefix: "STRY" },
  { id: "incident", label: "Incident", prefix: "INC" },
  { id: "problem", label: "Problem", prefix: "PRB" },
  { id: "sn_customerservice_case", label: "Customer service case", prefix: "CS" },
];

export function snTableForNumber(n: string): string | null {
  const pre = n.toUpperCase().match(/^[A-Z]+/)?.[0];
  return SN_TABLES.find(t => t.prefix === pre)?.id ?? null;
}

// "https://dev12345.service-now.com/now/nav" or "dev12345" → "dev12345".
export function cleanSnInstance(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  const m = s.match(/^(?:https:\/\/)?([a-z0-9][a-z0-9-]{1,62})\.service-now\.com(?:\/.*)?$/) ?? s.match(/^([a-z0-9][a-z0-9-]{1,62})$/);
  return m ? m[1]! : null;
}

const TABLE = /^[a-z][a-z0-9_]{1,79}$/;
export const cleanSnTable = (raw: unknown) => (typeof raw === "string" && TABLE.test(raw.trim()) ? raw.trim() : null);

function base(cfg: Pick<SnConfig, "instance">): string {
  const t = process.env.NODE_ENV !== "production" ? process.env.CRUMB_TRACKER_TEST_ORIGIN?.trim() : "";
  return t ? `${t}/sn/${cfg.instance}` : `https://${cfg.instance}.service-now.com`;
}

async function call<T>(cfg: SnConfig, method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${base(cfg)}${path}`, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`${cfg.user}:${open(cfg.password)}`).toString("base64")}`,
      accept: "application/json",
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
    redirect: "manual",
  });
  if (r.status === 401 || r.status === 403) throw new TrackerAuthError("servicenow");
  if (!r.ok) throw new Error(`servicenow ${method} ${path.split("?")[0]} ${r.status} ${(await r.text().catch(() => "")).slice(0, 160)}`);
  return r.json() as Promise<T>;
}

type DV = { value: string; display_value: string };
type RawRec = Record<string, DV | string | undefined>;
const dv = (f: DV | string | undefined) => (typeof f === "object" && f ? f : { value: String(f ?? ""), display_value: String(f ?? "") });

export type SnRecord = { sysId: string; number: string; title: string; state: string; stateValue: string; active: boolean; url: string; table: string };

function toRec(cfg: SnConfig, table: string, r: RawRec): SnRecord {
  const sysId = dv(r.sys_id).value;
  return {
    sysId,
    number: dv(r.number).display_value || sysId,
    title: dv(r.short_description).display_value,
    state: dv(r.state).display_value,
    stateValue: dv(r.state).value,
    active: dv(r.active).value !== "false",
    url: `https://${cfg.instance}.service-now.com/${table}.do?sys_id=${sysId}`,
    table,
  };
}

const FIELDS = "sys_id,number,short_description,state,active";

export async function createRecord(cfg: SnConfig, table: string, title: string, description: string): Promise<SnRecord> {
  const r = await call<{ result: RawRec }>(cfg, "POST", `/api/now/table/${table}?sysparm_display_value=all&sysparm_fields=${FIELDS}`, {
    short_description: title.slice(0, 160),
    description,
  });
  return toRec(cfg, table, r.result);
}

export async function getRecord(cfg: SnConfig, table: string, sysId: string): Promise<SnRecord | null> {
  try {
    const r = await call<{ result: RawRec }>(cfg, "GET", `/api/now/table/${table}/${sysId}?sysparm_display_value=all&sysparm_fields=${FIELDS}`);
    return toRec(cfg, table, r.result);
  } catch (err) {
    if (err instanceof Error && / 404 /.test(err.message)) return null;
    throw err;
  }
}

export async function findByNumber(cfg: SnConfig, table: string, number: string): Promise<SnRecord | null> {
  const r = await call<{ result: RawRec[] }>(cfg, "GET",
    `/api/now/table/${table}?sysparm_display_value=all&sysparm_fields=${FIELDS}&sysparm_limit=1&sysparm_query=${encodeURIComponent(`number=${number}`)}`);
  return r.result[0] ? toRec(cfg, table, r.result[0]) : null;
}

// Up to 100 at once, for the sync sweep.
export async function getRecords(cfg: SnConfig, table: string, sysIds: string[]): Promise<SnRecord[]> {
  const out: SnRecord[] = [];
  for (let i = 0; i < sysIds.length; i += 100) {
    const q = `sys_idIN${sysIds.slice(i, i + 100).join(",")}`;
    const r = await call<{ result: RawRec[] }>(cfg, "GET",
      `/api/now/table/${table}?sysparm_display_value=all&sysparm_fields=${FIELDS}&sysparm_limit=100&sysparm_query=${encodeURIComponent(q)}`);
    out.push(...r.result.map(x => toRec(cfg, table, x)));
  }
  return out;
}

export async function listRecent(cfg: SnConfig, table: string, n = 10): Promise<Array<{ identifier: string; title: string; stateName: string }>> {
  const r = await call<{ result: RawRec[] }>(cfg, "GET",
    `/api/now/table/${table}?sysparm_display_value=all&sysparm_fields=${FIELDS}&sysparm_limit=${n}&sysparm_query=${encodeURIComponent("ORDERBYDESCsys_created_on")}`);
  return r.result.map(x => toRec(cfg, table, x)).map(x => ({ identifier: x.number, title: x.title, stateName: x.state }));
}

// Customer service cases (CSM) changed after `since`, oldest first, picked by
// the admin's encoded query. Contact and account come dot-walked in one call.
export type SnCase = {
  sysId: string; number: string; title: string; description: string; state: string;
  contactEmail: string | null; contactName: string | null; account: string | null;
  updatedOn: string; // UTC "YYYY-MM-DD HH:MM:SS"
  url: string;
};

export const CASE_TABLE = "sn_customerservice_case";
const CASE_FIELDS = "sys_id,number,short_description,description,state,sys_updated_on,contact.email,contact.name,account.name";

export async function listCases(cfg: SnConfig, query: string, since: string | null, offset = 0, limit = 100): Promise<SnCase[]> {
  const q = [query.trim(), since ? `sys_updated_on>${since}` : "", "ORDERBYsys_updated_on"].filter(Boolean).join("^");
  const r = await call<{ result: RawRec[] }>(cfg, "GET",
    `/api/now/table/${CASE_TABLE}?sysparm_display_value=all&sysparm_exclude_reference_link=true&sysparm_fields=${CASE_FIELDS}&sysparm_limit=${limit}&sysparm_offset=${offset}&sysparm_query=${encodeURIComponent(q)}`);
  return r.result.map(x => {
    const sysId = dv(x.sys_id).value;
    const val = (k: string) => dv(x[k]).display_value || dv(x[k]).value || null;
    return {
      sysId,
      number: dv(x.number).display_value || sysId,
      title: dv(x.short_description).display_value,
      description: dv(x.description).display_value,
      state: dv(x.state).display_value,
      contactEmail: val("contact.email"),
      contactName: val("contact.name"),
      account: val("account.name"),
      // value (not display_value): stored UTC, whatever the user's time zone.
      updatedOn: dv(x.sys_updated_on).value,
      url: `https://${cfg.instance}.service-now.com/${CASE_TABLE}.do?sys_id=${sysId}`,
    };
  });
}

// Work notes are journal entries: each write adds one, none can be edited.
export async function addWorkNote(cfg: SnConfig, table: string, sysId: string, text: string): Promise<void> {
  await call(cfg, "PATCH", `/api/now/table/${table}/${sysId}?sysparm_fields=sys_id`, { work_notes: text });
}

// Tables differ in their state choices, so the category comes from the label
// (and "active" false, which every task table sets when a record closes).
export function snCategory(r: Pick<SnRecord, "state" | "active">): Cat | null {
  const s = r.state.toLowerCase();
  if (/cancel|declin|reject|won.?t/.test(s)) return "canceled";
  if (/closed|complete|resolved|done|released|deployed/.test(s) || !r.active) return "done";
  if (/progress|work|develop|testing|review|scheduled/.test(s)) return "doing";
  if (s) return "todo";
  return null;
}

// A pasted record link or number: ...?sys_id=<32 hex>, ENHC0001234, INC0010001.
export function parseSnRef(ref: string, instance: string): { sysId?: string; number?: string; table?: string } | null {
  const s = ref.trim();
  // Classic, nav_to.do?uri= and Next Experience links all hold "<table>.do?sys_id=" once decoded.
  let d = s;
  try { d = decodeURIComponent(s); } catch { /* keep as pasted */ }
  const u = d.match(/^https:\/\/([a-z0-9-]+)\.service-now\.com\/(?:.*[/=])?([a-z0-9_]+)\.do\?(?:.*&)?sys_id=([0-9a-f]{32})/i);
  if (u) return u[1]!.toLowerCase() === instance ? { table: u[2], sysId: u[3]!.toLowerCase() } : null;
  if (/^[A-Z]{2,8}\d{5,10}$/i.test(s)) return { number: s.toUpperCase() };
  return null;
}

export const snUid = (cfg: Pick<SnConfig, "instance">, table: string, sysId: string) => `${cfg.instance}:${table}:${sysId}`;
