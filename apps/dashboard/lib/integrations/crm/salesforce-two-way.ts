import "server-only";
import { createHash } from "node:crypto";
import { and, eq, isNull, notInArray, sql } from "drizzle-orm";
import {
  db, accounts, accountUsers, crmOpportunities, crmWritebacks, items, type Workspace,
} from "@crumb/db";
import { statusLabel } from "@crumb/ui";
import { normalizeLang } from "@/lib/email/customer-i18n";
import { listFields } from "@/lib/custom-fields-db";
import { coerceValue, type FieldDef } from "@/lib/custom-fields";
import { originFromHeaders } from "@/lib/origin";
import { sfClient, type SfClient } from "./salesforce";
import { dollarsToArrCents, safeFieldName } from "./types";
import { isRenewalType, resolveCrmSync, stageKind } from "./config";

// The Salesforce half of two-way sync, run after the account sweep in
// sync.ts. Each step reads Salesforce and writes Crumb, except the last:
//   1. account details: parent account, renewal date field, mapped fields
//   2. contacts: link people Crumb already has, by email (never creates any)
//   3. opportunities, renewals included: open ones and those closed in the
//      last two years
//   4. renewal dates from open renewal opportunities, when no field is mapped
//   5. write-back: each request on a Salesforce account becomes a
//      Crumb_Request__c record (the Crumb package's object) with its status
//      and link, written only when it changed
// Any failure throws to the caller, which reports the sync as partial.

export type TwoWayResult = {
  contactsLinked: number;
  opportunities: number;
  renewals: number;
  written: number;
  // off: an admin turned it off. no_package: the org has no Crumb_Request__c.
  writeBack: "off" | "no_package" | "ok";
};

const OPP_SOQL =
  "SELECT Id, Name, AccountId, StageName, IsClosed, IsWon, Amount, CloseDate, Type FROM Opportunity " +
  "WHERE IsClosed = false OR CloseDate = LAST_N_DAYS:730";

// SOQL string literal: backslash and quote are the characters to escape.
export const soqlString = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

const day = (v: unknown): Date | null => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  const d = new Date(`${v.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};

export async function syncSalesforceTwoWay(workspace: Workspace): Promise<TwoWayResult> {
  const client = sfClient(workspace);
  if (!client) return { contactsLinked: 0, opportunities: 0, renewals: 0, written: 0, writeBack: "off" };
  const cfg = resolveCrmSync(workspace.crmSync);

  const linked = await db
    .select({ id: accounts.id, extId: accounts.externalCrmId })
    .from(accounts)
    .where(and(eq(accounts.workspaceId, workspace.id), eq(accounts.externalCrmProvider, "salesforce")));
  const byExt = new Map(linked.map((a) => [a.extId!, a.id]));

  await syncAccountDetails(workspace.id, client, cfg, byExt);
  const contactsLinked = await linkContacts(workspace.id, client, cfg.contactLanguageField);
  const opportunities = await syncOpportunities(workspace.id, client, byExt);
  const renewals = cfg.renewalField ? await countRenewals(workspace.id) : await renewalsFromOpportunities(workspace.id);
  const wb = cfg.writeBack ? await writeBack(workspace.id, client) : { written: 0, writeBack: "off" as const };
  return { contactsLinked, opportunities, renewals, ...wb };
}

// ── 1. account details ───────────────────────────────────────

async function syncAccountDetails(
  workspaceId: string,
  client: SfClient,
  cfg: ReturnType<typeof resolveCrmSync>,
  byExt: Map<string, string>,
) {
  const fields = (await listFields(workspaceId, "account")).filter((f) => cfg.fieldMap[f.id]);
  const mapped = fields.map((f) => ({ def: f, sf: safeFieldName(cfg.fieldMap[f.id])! })).filter((m) => m.sf);
  const renewalField = safeFieldName(cfg.renewalField);
  const cols = new Set(["Id", "ParentId", ...(renewalField ? [renewalField] : []), ...mapped.map((m) => m.sf)]);

  for await (const page of client.query<Record<string, unknown> & { Id: string }>(
    `SELECT ${[...cols].join(", ")} FROM Account WHERE Name != null`,
  )) {
    const rows: Array<{ id: string; parent: string | null; renewal: string | null; setRenewal: boolean; cv: Record<string, unknown>; drop: string[] }> = [];
    for (const r of page) {
      const id = byExt.get(r.Id);
      if (!id) continue;
      const cv: Record<string, unknown> = {};
      const drop: string[] = [];
      for (const m of mapped) {
        const v = toFieldValue(m.def, r[m.sf]);
        if (v === null) drop.push(m.def.id);
        else cv[m.def.id] = v;
      }
      const parentExt = typeof r.ParentId === "string" ? r.ParentId : null;
      rows.push({
        id,
        parent: parentExt ? byExt.get(parentExt) ?? null : null,
        renewal: renewalField ? day(r[renewalField])?.toISOString() ?? null : null,
        setRenewal: !!renewalField,
        cv,
        drop,
      });
    }
    if (!rows.length) continue;
    await db.execute(sql`
      UPDATE accounts a SET
        parent_account_id = CASE WHEN v.parent = a.id THEN NULL ELSE v.parent END,
        renewal_date = CASE WHEN v.set_renewal THEN v.renewal ELSE a.renewal_date END,
        custom_values = (a.custom_values - v.drop) || v.cv
      FROM jsonb_to_recordset(${JSON.stringify(rows.map((r) => ({
        id: r.id, parent: r.parent, renewal: r.renewal, set_renewal: r.setRenewal, cv: r.cv, drop: r.drop,
      })))}::jsonb) AS v(id uuid, parent uuid, renewal timestamptz, set_renewal boolean, cv jsonb, drop text[])
      WHERE a.id = v.id AND a.workspace_id = ${workspaceId}
    `);
  }
}

// A Salesforce value in the mapped field's shape, or null to clear it. A
// value the field can't hold (a picklist choice Crumb doesn't have) clears it
// rather than failing the sync.
export function toFieldValue(def: FieldDef, raw: unknown): unknown {
  if (raw === null || raw === undefined || raw === "") return null;
  const input = def.type === "multi_select" && typeof raw === "string" ? raw.split(";") : def.type === "date" && typeof raw === "string" ? raw.slice(0, 10) : raw;
  try {
    return coerceValue(def, input);
  } catch {
    return null;
  }
}

// ── 2. contacts ──────────────────────────────────────────────

// With a language field picked, each matched contact's value sets the
// language their customer emails go out in. An empty value, or a language
// Crumb doesn't write, leaves it as it was.
async function linkContacts(workspaceId: string, client: SfClient, langField: string | null = null): Promise<number> {
  const people = await db
    .select({ id: accountUsers.id, email: accountUsers.email })
    .from(accountUsers)
    .where(eq(accountUsers.workspaceId, workspaceId));
  const byEmail = new Map<string, string>();
  for (const p of people) if (/@/.test(p.email) && !/\.invalid$/i.test(p.email)) byEmail.set(p.email.toLowerCase(), p.id);
  const emails = [...byEmail.keys()];
  let n = 0;
  for (let i = 0; i < emails.length; i += 150) {
    const batch = emails.slice(i, i + 150);
    for await (const page of client.query<{ Id: string; Email: string | null } & Record<string, unknown>>(
      `SELECT Id, Email${langField ? `, ${langField}` : ""} FROM Contact WHERE Email IN (${batch.map(soqlString).join(", ")})`,
    )) {
      for (const c of page) {
        const id = c.Email ? byEmail.get(c.Email.toLowerCase()) : undefined;
        if (!id) continue;
        const lang = langField ? normalizeLang(c[langField]) : null;
        await db.update(accountUsers).set(lang ? { externalCrmId: c.Id, locale: lang } : { externalCrmId: c.Id }).where(eq(accountUsers.id, id));
        n++;
      }
    }
  }
  return n;
}

// ── 3. opportunities ─────────────────────────────────────────

type SfOpp = {
  Id: string; Name: string | null; AccountId: string | null; StageName: string | null;
  IsClosed: boolean; IsWon: boolean; Amount: number | null; CloseDate: string | null; Type: string | null;
};

async function syncOpportunities(workspaceId: string, client: SfClient, byExt: Map<string, string>): Promise<number> {
  const seen: string[] = [];
  const now = new Date();
  for await (const page of client.query<SfOpp>(OPP_SOQL)) {
    if (!page.length) continue;
    await db
      .insert(crmOpportunities)
      .values(page.map((o) => ({
        workspaceId,
        accountId: o.AccountId ? byExt.get(o.AccountId) ?? null : null,
        provider: "salesforce",
        externalId: o.Id,
        name: (o.Name ?? "Untitled opportunity").slice(0, 255),
        stage: o.StageName,
        stageKind: stageKind(o.IsClosed, o.IsWon),
        amountCents: dollarsToArrCents(o.Amount),
        closeDate: day(o.CloseDate),
        isRenewal: isRenewalType(o.Type),
        url: `${client.instanceUrl}/lightning/r/Opportunity/${o.Id}/view`,
        syncedAt: now,
      })))
      .onConflictDoUpdate({
        target: [crmOpportunities.workspaceId, crmOpportunities.provider, crmOpportunities.externalId],
        set: {
          accountId: sql`excluded.account_id`,
          name: sql`excluded.name`,
          stage: sql`excluded.stage`,
          stageKind: sql`excluded.stage_kind`,
          amountCents: sql`excluded.amount_cents`,
          closeDate: sql`excluded.close_date`,
          isRenewal: sql`excluded.is_renewal`,
          url: sql`excluded.url`,
          syncedAt: now,
        },
      });
    seen.push(...page.map((o) => o.Id));
  }
  // Deals Salesforce no longer returns (deleted, or closed over two years
  // ago) go, unless a request links them: a link keeps its last numbers.
  await db.delete(crmOpportunities).where(and(
    eq(crmOpportunities.workspaceId, workspaceId),
    eq(crmOpportunities.provider, "salesforce"),
    seen.length ? notInArray(crmOpportunities.externalId, seen) : sql`true`,
    sql`NOT EXISTS (SELECT 1 FROM item_opportunities io WHERE io.opportunity_id = crm_opportunities.id)`,
  ));
  return seen.length;
}

// ── 4. renewal dates ─────────────────────────────────────────

// Earliest open renewal opportunity closing today or later, per account.
async function renewalsFromOpportunities(workspaceId: string): Promise<number> {
  await db.execute(sql`
    UPDATE accounts a SET renewal_date = r.next
    FROM (
      SELECT acc.id, (
        SELECT MIN(o.close_date) FROM crm_opportunities o
        WHERE o.account_id = acc.id AND o.is_renewal AND o.stage_kind = 'open'
          AND o.close_date >= date_trunc('day', now())
      ) AS next
      FROM accounts acc
      WHERE acc.workspace_id = ${workspaceId} AND acc.external_crm_provider = 'salesforce'
    ) r
    WHERE a.id = r.id AND a.renewal_date IS DISTINCT FROM r.next
  `);
  return countRenewals(workspaceId);
}

async function countRenewals(workspaceId: string): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(accounts)
    .where(and(eq(accounts.workspaceId, workspaceId), sql`${accounts.renewalDate} IS NOT NULL`));
  return r?.n ?? 0;
}

// ── 5. write-back ────────────────────────────────────────────

// The Crumb package's object, with its namespace prefix once it ships as a
// managed package ("crumb__"), or none from the unmanaged source.
async function requestObject(client: SfClient): Promise<{ name: string; ns: string } | null> {
  const data = await client.get<{ sobjects?: Array<{ name: string }> }>("/sobjects");
  for (const o of data.sobjects ?? []) {
    const m = /^(?:([A-Za-z0-9]+)__)?Crumb_Request__c$/.exec(o.name);
    if (m) return { name: o.name, ns: m[1] ? `${m[1]}__` : "" };
  }
  return null;
}

export type WriteBackRecord = {
  shortId: string;
  title: string;
  status: string;
  type: string;
  accountExt: string;
  opportunityExt: string | null;
  reach: number;
};

// The record Crumb writes for one request. Field names follow the package
// (salesforce/force-app/main/default/objects/Crumb_Request__c).
export function writeBackFields(r: WriteBackRecord, ns: string, origin: string | null): Record<string, unknown> {
  return {
    Name: r.title.slice(0, 80),
    [`${ns}Status__c`]: statusLabel(r.status),
    [`${ns}Type__c`]: r.type,
    [`${ns}URL__c`]: origin ? `${origin}/thread/${r.shortId}` : null,
    [`${ns}Account__c`]: r.accountExt,
    [`${ns}Opportunity__c`]: r.opportunityExt,
    [`${ns}Accounts_Asking__c`]: r.reach,
  };
}

const REWRITE_MS = 7 * 24 * 3600 * 1000;
const hashOf = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

async function writeBack(workspaceId: string, client: SfClient): Promise<{ written: number; writeBack: "no_package" | "ok" }> {
  const obj = await requestObject(client);
  if (!obj) return { written: 0, writeBack: "no_package" };
  const origin = originFromHeaders(new Headers());

  // Every request on a Salesforce account that isn't a folded duplicate, with
  // the first deal linked to it and how many accounts ask for it.
  const rows = await db
    .select({
      id: items.id,
      shortId: items.shortId,
      title: items.title,
      status: items.status,
      type: items.type,
      accountExt: accounts.externalCrmId,
      opportunityExt: sql<string | null>`(
        SELECT o.external_id FROM item_opportunities io
        JOIN crm_opportunities o ON o.id = io.opportunity_id
        WHERE io.item_id = items.id AND o.provider = 'salesforce'
        ORDER BY io.created_at LIMIT 1
      )`,
      reach: sql<number>`(
        SELECT COUNT(DISTINCT g.account_id)::int FROM items g
        WHERE g.id = items.id OR g.merged_into_id = items.id
      )`,
      hash: crmWritebacks.hash,
      writtenAt: crmWritebacks.writtenAt,
    })
    .from(items)
    .innerJoin(accounts, eq(accounts.id, items.accountId))
    .leftJoin(crmWritebacks, and(eq(crmWritebacks.itemId, items.id), eq(crmWritebacks.provider, "salesforce")))
    .where(and(
      eq(items.workspaceId, workspaceId),
      eq(accounts.externalCrmProvider, "salesforce"),
      isNull(items.mergedIntoId),
    ));

  const changed = rows
    .map((r) => {
      const fields = writeBackFields({ ...r, accountExt: r.accountExt! }, obj.ns, origin);
      return { r, fields, hash: hashOf(fields) };
    })
    // Changed since the last write, or not written for a week: a weekly
    // rewrite puts back a record someone deleted in Salesforce.
    .filter((x) => x.hash !== x.r.hash || !x.r.writtenAt || Date.now() - x.r.writtenAt.getTime() > REWRITE_MS);

  let written = 0;
  const extField = `${obj.ns}Crumb_Id__c`;
  for (let i = 0; i < changed.length; i += 200) {
    const batch = changed.slice(i, i + 200);
    const resp = await client.send("PATCH", `/composite/sobjects/${obj.name}/${extField}`, {
      allOrNone: false,
      records: batch.map((x) => ({ attributes: { type: obj.name }, [extField]: x.r.shortId, ...x.fields })),
    });
    if (!resp.ok) throw new Error(`salesforce_writeback_failed: ${resp.status}`);
    const results = (await resp.json()) as Array<{ id?: string; success: boolean }>;
    const ok = batch.filter((_, j) => results[j]?.success);
    if (ok.length) {
      await db
        .insert(crmWritebacks)
        .values(ok.map((x) => ({
          workspaceId,
          itemId: x.r.id,
          provider: "salesforce",
          externalId: results[batch.indexOf(x)]?.id ?? null,
          hash: x.hash,
        })))
        .onConflictDoUpdate({
          target: [crmWritebacks.itemId, crmWritebacks.provider],
          set: { hash: sql`excluded.hash`, externalId: sql`excluded.external_id`, writtenAt: new Date() },
        });
      written += ok.length;
    }
  }
  return { written, writeBack: "ok" };
}
