import "server-only";
import { and, eq } from "drizzle-orm";
import { db, accounts, type CustomValues } from "@crumb/db";
import { listFields } from "./custom-fields-db";
import { displayValue } from "./custom-fields";
import { arrSourceLabel, arrSourceMayReplace } from "./arr-sources";
import { LEVELS, parseAttributeRecords, planRecord, unknownKeys, type AttrRecord } from "./account-attributes";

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
  /** Accounts whose ARR an assistant's import left alone, and what it comes from. */
  arrKept: Array<{ account: string; from: string }>;
  /** The first rows that change something, for the preview table. */
  changes: Array<{ line: number; account: string; isNew: boolean; changes: AttrChange[] }>;
};

const PREVIEW_ROWS = 50;
const ERROR_ROWS = 100;
const dollars = (c: number) => `$${Math.round(c / 100).toLocaleString("en-US")}`;

type Acct = { id: string | null; name: string; crmId: string | null; crmProvider: string | null; arrCents: number; arrSource: string; values: CustomValues; parentId: string | null; level: string };

/**
 * Read `text`, match each record to an account and set its ARR and custom
 * values. With dryRun nothing is written: the result says what would change.
 * With create, a record whose name matches no account makes a new one.
 * With hideArr (a role that can't see ARR) a file that sets ARR is refused whole:
 * the preview would show the current amount, and the count of changed rows
 * would confirm a guess.
 * With assistant (MCP), ARR is marked "import": it never replaces an amount a
 * person typed or a connection keeps fresh, and a connection made later takes
 * over. With crm too, a record's crm_id is kept as that CRM's own id, so
 * connecting it afterwards finds the same accounts.
 * A record that fails leaves its account as it was; the others still apply.
 */
export async function importAccountAttributes(
  workspaceId: string,
  text: string,
  opts: { dryRun: boolean; create: boolean; hideArr: boolean; assistant?: boolean; crm?: "hubspot" | "salesforce" },
): Promise<AttrResult> {
  const base: AttrResult = { ok: false, dryRun: opts.dryRun, created: 0, updated: 0, unchanged: 0, failed: 0, ignored: [], errors: [], arrKept: [], changes: [] };
  const parsed = parseAttributeRecords(text);
  if (parsed.error) return { ...base, error: parsed.error };
  if (opts.hideArr && parsed.records.some((r) => r.arr !== undefined || r.arrCents !== undefined)) {
    return { ...base, error: "Your role can't see ARR, so it can't import it. Remove the ARR column and try again." };
  }

  const [rows, fields] = await Promise.all([
    db.select({ id: accounts.id, name: accounts.name, crmId: accounts.externalCrmId, crmProvider: accounts.externalCrmProvider, arrCents: accounts.arrCents, arrSource: accounts.arrSource, values: accounts.customValues, parentId: accounts.parentAccountId, level: accounts.level })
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
  const crm = opts.assistant ? opts.crm : undefined;
  const arrSource = opts.assistant ? "import" : "manual";
  // Hierarchy: the parent record each account should point at (null clears),
  // and its level. Resolved after new accounts exist.
  const parents = new Map<Acct, Acct | null>();
  const levels = new Map<Acct, string>();
  const fresh = new Set<Acct>();

  const find = (r: AttrRecord): Acct | undefined =>
    (r.id ? byId.get(r.id) : undefined) ?? (r.crmId ? byCrm.get(r.crmId) : undefined) ?? (r.name ? byName.get(r.name.toLowerCase()) : undefined);
  const fail = (line: number, error: string) => {
    out.failed++;
    if (out.errors.length < ERROR_ROWS) out.errors.push({ line, error });
  };

  for (let r of parsed.records) {
    let acct = find(r);
    if (!acct) {
      if (r.id || (r.crmId && !crm) || !r.name) { fail(r.line, r.name || r.id || r.crmId ? "No account matches this id or name." : "Give each record a name, id or crm_id."); continue; }
      if (!opts.create) { fail(r.line, `No account is named "${r.name}".`); continue; }
      if (r.name.length > 120) { fail(r.line, "Account names can be 120 characters at most."); continue; }
      acct = { id: null, name: r.name, crmId: null, crmProvider: null, arrCents: 0, arrSource, values: {}, parentId: null, level: "account" };
      byName.set(r.name.toLowerCase(), acct);
      fresh.add(acct);
    }
    if (opts.assistant && (r.arr !== undefined || r.arrCents !== undefined) && !arrSourceMayReplace("import", acct.arrSource, acct.arrCents)) {
      out.arrKept.push({ account: acct.name, from: arrSourceLabel(acct.arrSource, acct.crmProvider) ?? "typed in by hand" });
      r = { ...r, arr: undefined, arrCents: undefined };
    }
    const plan = planRecord(r, fields, { arrCents: acct.arrCents, values: acct.values });
    if (!plan.ok) { fail(plan.line, plan.error); continue; }
    const hier: AttrChange[] = [];
    if (r.level !== undefined && r.level !== acct.level) {
      if (!(LEVELS as readonly string[]).includes(r.level)) { fail(r.line, "Level must be parent, account or location."); continue; }
      hier.push({ field: "Level", from: fresh.has(acct) ? "" : acct.level, to: r.level });
    }
    let parent: Acct | null | undefined;
    if (r.parent !== undefined) {
      parent = r.parent ? (byId.get(r.parent) ?? byCrm.get(r.parent) ?? byName.get(r.parent.toLowerCase())) : null;
      if (parent === undefined) { fail(r.line, `No account "${r.parent}" to use as the parent.`); continue; }
      if (parent === acct) { fail(r.line, "An account can't be its own parent."); continue; }
      const was = acct.parentId ? byId.get(acct.parentId)?.name ?? "" : "";
      if ((parent?.name ?? "") !== was || (parent && parent.id === null)) hier.push({ field: "Parent", from: was, to: parent?.name ?? "" });
    }
    const link = !!crm && !!r.crmId && !acct.crmId && !byCrm.has(r.crmId);
    if (link) { acct.crmId = r.crmId!; acct.crmProvider = crm!; byCrm.set(r.crmId!, acct); }
    if (!plan.changed.length && !hier.length && !link && !fresh.has(acct)) { out.unchanged++; continue; }
    if (r.level !== undefined && hier.some(h => h.field === "Level")) levels.set(acct, r.level);
    if (parent !== undefined && hier.some(h => h.field === "Parent")) parents.set(acct, parent);

    const changes: AttrChange[] = [...hier];
    if (link) changes.push({ field: `${crm === "hubspot" ? "HubSpot" : "Salesforce"} id`, from: "", to: r.crmId! });
    if (plan.arrCents !== null) changes.push({ field: "ARR", from: fresh.has(acct) ? "" : dollars(acct.arrCents), to: dollars(plan.arrCents) });
    for (const [id, f] of fieldById) {
      const was = displayValue(f, acct.values[id]);
      const now = displayValue(f, plan.values[id]);
      if (was !== now) changes.push({ field: f.label, from: was, to: now });
    }
    if (out.changes.length < PREVIEW_ROWS) out.changes.push({ line: r.line, account: acct.name, isNew: fresh.has(acct), changes });

    const w = writes.get(acct) ?? { arr: false };
    if (plan.arrCents !== null) { acct.arrCents = plan.arrCents; acct.arrSource = arrSource; w.arr = true; }
    acct.values = plan.values;
    writes.set(acct, w);
  }
  out.created = fresh.size;
  out.updated = [...writes.keys()].filter((a) => !fresh.has(a)).length;

  // A parent chain must end: no account may sit under itself.
  const parentOf = (a: Acct): Acct | null | undefined => (parents.has(a) ? parents.get(a) : (a.parentId ? byId.get(a.parentId) : null));
  for (const a of parents.keys()) {
    let p = parentOf(a);
    for (let k = 0; p && k < 10; k++, p = parentOf(p)) {
      if (p === a) { parents.delete(a); fail(0, `${a.name}: that parent would make a loop.`); break; }
    }
  }

  if (opts.dryRun || (writes.size === 0 && parents.size === 0 && levels.size === 0)) return out;
  await db.transaction(async (tx) => {
    for (const [a, w] of writes) {
      if (a.id === null) {
        const [made] = await tx.insert(accounts).values({ workspaceId, name: a.name, arrCents: a.arrCents, arrSource: a.arrSource, externalCrmProvider: a.crmProvider, externalCrmId: a.crmId, customValues: a.values }).returning({ id: accounts.id });
        a.id = made.id;
      } else {
        // ARR from a file counts as typed in: a CRM sync won't overwrite it
        // unless the workspace lets the CRM win.
        await tx.update(accounts)
          .set({ customValues: a.values, externalCrmProvider: a.crmProvider, externalCrmId: a.crmId, ...(w.arr ? { arrCents: a.arrCents, arrSource } : {}) })
          .where(and(eq(accounts.id, a.id), eq(accounts.workspaceId, workspaceId)));
      }
    }
    for (const a of new Set([...parents.keys(), ...levels.keys()])) {
      if (!a.id) continue;
      const p = parents.get(a);
      await tx.update(accounts).set({
        ...(parents.has(a) ? { parentAccountId: p?.id ?? null } : {}),
        ...(levels.has(a) ? { level: levels.get(a)! } : {}),
      }).where(and(eq(accounts.id, a.id), eq(accounts.workspaceId, workspaceId)));
    }
  });
  return out;
}
