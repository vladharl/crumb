import "server-only";
import { and, eq } from "drizzle-orm";
import { db, accounts, type CustomValues } from "@crumb/db";
import { listFields } from "./custom-fields-db";
import { displayValue } from "./custom-fields";
import { parseAttributeRecords, planRecord, unknownKeys, type AttrRecord } from "./account-attributes";

export type AttrChange = { field: string; from: string; to: string };
export type AttrResult = {
  ok: boolean;
  /** Set when the input as a whole can't be read. */
  error?: string;
  dryRun: boolean;
  created: number;
  updated: number;
  unchanged: number;
  failed: number;
  /** Keys that match no field; their values are skipped. */
  ignored: string[];
  errors: Array<{ line: number; error: string }>;
  /** The first rows that change something, for the preview table. */
  changes: Array<{ line: number; account: string; isNew: boolean; changes: AttrChange[] }>;
};

const PREVIEW_ROWS = 50;
const ERROR_ROWS = 100;
const dollars = (c: number) => `$${Math.round(c / 100).toLocaleString("en-US")}`;

type Acct = { id: string | null; name: string; crmId: string | null; arrCents: number; values: CustomValues };

/**
 * Read `text`, match each record to an account and set its ARR and custom
 * values. With dryRun nothing is written: the result says what would change.
 * With create, a record whose name matches no account makes a new one.
 * A record that fails leaves its account as it was; the others still apply.
 */
export async function importAccountAttributes(
  workspaceId: string,
  text: string,
  opts: { dryRun: boolean; create: boolean },
): Promise<AttrResult> {
  const base: AttrResult = { ok: false, dryRun: opts.dryRun, created: 0, updated: 0, unchanged: 0, failed: 0, ignored: [], errors: [], changes: [] };
  const parsed = parseAttributeRecords(text);
  if (parsed.error) return { ...base, error: parsed.error };

  const [rows, fields] = await Promise.all([
    db.select({ id: accounts.id, name: accounts.name, crmId: accounts.externalCrmId, arrCents: accounts.arrCents, values: accounts.customValues })
      .from(accounts).where(eq(accounts.workspaceId, workspaceId)),
    listFields(workspaceId, "account"),
  ]);
  const all: Acct[] = rows.map((r) => ({ ...r, arrCents: Number(r.arrCents), values: r.values ?? {} }));
  const byId = new Map(all.map((a) => [a.id!, a]));
  const byCrm = new Map(all.filter((a) => a.crmId).map((a) => [a.crmId!, a]));
  const byName = new Map<string, Acct>();
  for (const a of all) if (!byName.has(a.name.toLowerCase())) byName.set(a.name.toLowerCase(), a);

  const out: AttrResult = { ...base, ok: true, ignored: unknownKeys(parsed.records, fields) };
  const fieldById = new Map(fields.map((f) => [f.id, f]));
  const writes = new Map<Acct, { arr: boolean }>();
  const fresh = new Set<Acct>();

  const find = (r: AttrRecord): Acct | undefined =>
    (r.id ? byId.get(r.id) : undefined) ?? (r.crmId ? byCrm.get(r.crmId) : undefined) ?? (r.name ? byName.get(r.name.toLowerCase()) : undefined);
  const fail = (line: number, error: string) => {
    out.failed++;
    if (out.errors.length < ERROR_ROWS) out.errors.push({ line, error });
  };

  for (const r of parsed.records) {
    let acct = find(r);
    if (!acct) {
      if (r.id || r.crmId || !r.name) { fail(r.line, r.name || r.id || r.crmId ? "No account matches this id or name." : "Give each record a name, id or crm_id."); continue; }
      if (!opts.create) { fail(r.line, `No account is named "${r.name}".`); continue; }
      if (r.name.length > 120) { fail(r.line, "Account names can be 120 characters at most."); continue; }
      acct = { id: null, name: r.name, crmId: null, arrCents: 0, values: {} };
      byName.set(r.name.toLowerCase(), acct);
      fresh.add(acct);
    }
    const plan = planRecord(r, fields, { arrCents: acct.arrCents, values: acct.values });
    if (!plan.ok) { fail(plan.line, plan.error); continue; }
    if (!plan.changed.length && !fresh.has(acct)) { out.unchanged++; continue; }

    const changes: AttrChange[] = [];
    if (plan.arrCents !== null) changes.push({ field: "ARR", from: fresh.has(acct) ? "" : dollars(acct.arrCents), to: dollars(plan.arrCents) });
    for (const [id, f] of fieldById) {
      const was = displayValue(f, acct.values[id]);
      const now = displayValue(f, plan.values[id]);
      if (was !== now) changes.push({ field: f.label, from: was, to: now });
    }
    if (out.changes.length < PREVIEW_ROWS) out.changes.push({ line: r.line, account: acct.name, isNew: fresh.has(acct), changes });

    const w = writes.get(acct) ?? { arr: false };
    if (plan.arrCents !== null) { acct.arrCents = plan.arrCents; w.arr = true; }
    acct.values = plan.values;
    writes.set(acct, w);
  }
  out.created = fresh.size;
  out.updated = [...writes.keys()].filter((a) => !fresh.has(a)).length;

  if (opts.dryRun || writes.size === 0) return out;
  await db.transaction(async (tx) => {
    for (const [a, w] of writes) {
      if (a.id === null) {
        await tx.insert(accounts).values({ workspaceId, name: a.name, arrCents: a.arrCents, customValues: a.values });
      } else {
        // Imported ARR counts as typed in: a CRM sync won't overwrite it
        // unless the workspace lets the CRM win.
        await tx.update(accounts)
          .set({ customValues: a.values, ...(w.arr ? { arrCents: a.arrCents, arrSource: "manual" } : {}) })
          .where(and(eq(accounts.id, a.id), eq(accounts.workspaceId, workspaceId)));
      }
    }
  });
  return out;
}
