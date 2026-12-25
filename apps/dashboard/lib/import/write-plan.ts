import "server-only";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db, accounts, accountUsers, initiatives, itemRecords, items, productAreas, statusEvents, workspaces } from "@crumb/db";
import { createItem, SubmitterBlockedError } from "@/lib/items/create";
import { emailDomain, FREE_MAIL } from "@/lib/account-match";
import type { ImportPlan } from "./productboard";

// Writes an import plan (lib/import/productboard, lib/import/ideas): product
// areas and initiatives reused by name, accounts by name, people by email.
// Items already imported (same source and source URL) are skipped, so a second
// run adds only what is new. Nobody is emailed.

export type WriteResult = { created: number; initiatives: number; areas: number; accountsCreated: number; skipped: number };

// Items already imported: an item of this source whose source URL is in the plan.
export async function alreadyImported(workspaceId: string, source: string, urls: string[]): Promise<Set<string>> {
  if (urls.length === 0) return new Set();
  const out = new Set<string>();
  for (let i = 0; i < urls.length; i += 1000) {
    const rows = await db.select({ url: items.sourceUrl }).from(items)
      .where(and(eq(items.workspaceId, workspaceId), eq(items.source, source), isNotNull(items.sourceUrl), inArray(items.sourceUrl, urls.slice(i, i + 1000))));
    for (const r of rows) out.add(r.url!);
  }
  return out;
}

// The same by record, for requests an assistant brought in.
async function knownRecords(workspaceId: string, plan: ImportPlan): Promise<Set<string>> {
  const keys = plan.requests.flatMap(q => (q.record ? [q.record.key] : []));
  if (!keys.length) return new Set();
  const rows = await db.select({ id: itemRecords.recordId }).from(itemRecords)
    .where(and(eq(itemRecords.workspaceId, workspaceId), eq(itemRecords.provider, "import"), inArray(itemRecords.recordId, keys)));
  return new Set(rows.map(r => r.id));
}

const initials = (s: string) => (s.split(/\s+|@/).filter(Boolean).slice(0, 2).map(x => x[0]!.toUpperCase()).join("") || "?").slice(0, 4);

export async function writeImportPlan(ws: { id: string }, plan: ImportPlan, opts: { source: string; label: string }): Promise<WriteResult> {
  // Product areas: reuse one with the same name under the same parent.
  const existingAreas = await db.select({ id: productAreas.id, name: productAreas.name, parentId: productAreas.parentId })
    .from(productAreas).where(eq(productAreas.workspaceId, ws.id));
  const areaId = new Map<string, string>();
  let areasCreated = 0;
  for (const a of [...plan.areas.filter(x => !x.parentKey), ...plan.areas.filter(x => x.parentKey)]) {
    const parentId = a.parentKey ? areaId.get(a.parentKey) ?? null : null;
    const hit = existingAreas.find(e => e.name.toLowerCase() === a.name.toLowerCase() && e.parentId === parentId);
    if (hit) { areaId.set(a.key, hit.id); continue; }
    const [row] = await db.insert(productAreas).values({ workspaceId: ws.id, parentId, name: a.name, source: "import" }).returning({ id: productAreas.id });
    areaId.set(a.key, row!.id);
    existingAreas.push({ id: row!.id, name: a.name, parentId });
    areasCreated++;
  }

  // Initiatives: reuse one with the same name.
  const existingInits = new Map((await db.select({ id: initiatives.id, name: initiatives.name }).from(initiatives)
    .where(eq(initiatives.workspaceId, ws.id))).map(i => [i.name.toLowerCase(), i.id]));
  const initId = new Map<string, { id: string; areaId: string | null }>();
  let initsCreated = 0;
  for (const i of plan.initiatives) {
    const area = i.areaKey ? areaId.get(i.areaKey) ?? null : null;
    let id = existingInits.get(i.name.toLowerCase());
    if (!id) {
      const [seqRow] = await db.update(workspaces).set({ nextInitiativeSeq: sql`${workspaces.nextInitiativeSeq} + 1` })
        .where(eq(workspaces.id, ws.id)).returning({ next: workspaces.nextInitiativeSeq });
      const seq = (seqRow?.next ?? 1) - 1;
      const [row] = await db.insert(initiatives).values({
        workspaceId: ws.id, seq, shortId: `IN-${seq}`, name: i.name, description: i.description || null, status: i.status,
      }).returning({ id: initiatives.id });
      id = row!.id;
      existingInits.set(i.name.toLowerCase(), id);
      initsCreated++;
    }
    initId.set(i.featureId, { id, areaId: area });
  }

  const accountByName = new Map((await db.select({ id: accounts.id, name: accounts.name }).from(accounts)
    .where(eq(accounts.workspaceId, ws.id))).map(a => [a.name.toLowerCase(), { id: a.id, name: a.name }]));
  const accountByDomain = new Map<string, { id: string; name: string }>();
  for (const p of await db.select({ email: accountUsers.email, id: accounts.id, name: accounts.name }).from(accountUsers)
    .innerJoin(accounts, eq(accounts.id, accountUsers.accountId)).where(eq(accountUsers.workspaceId, ws.id))) {
    const d = emailDomain(p.email);
    if (d && !FREE_MAIL.has(d) && !accountByDomain.has(d)) accountByDomain.set(d, { id: p.id, name: p.name });
  }
  const seen = await alreadyImported(ws.id, opts.source, plan.requests.flatMap(q => (q.url ? [q.url] : [])));
  const known = await knownRecords(ws.id, plan);
  let created = 0, accountsCreated = 0, skipped = plan.skipped.noTitle + plan.skipped.archived;
  for (const q of plan.requests) {
    if ((q.url && seen.has(q.url)) || (q.record && known.has(q.record.key))) { skipped++; continue; }
    if (q.record) known.add(q.record.key);
    let [person] = await db
      .select({ id: accountUsers.id, name: accountUsers.name, accountId: accountUsers.accountId, accountName: accounts.name })
      .from(accountUsers).innerJoin(accounts, eq(accounts.id, accountUsers.accountId))
      .where(and(eq(accountUsers.workspaceId, ws.id), eq(accountUsers.email, q.email))).limit(1);
    if (!person) {
      // A colleague with the same work domain names the account, else the company name.
      const domain = emailDomain(q.email);
      let acc = (domain && !FREE_MAIL.has(domain) && !q.email.endsWith("@import.invalid") ? accountByDomain.get(domain) : undefined)
        ?? accountByName.get(q.company.toLowerCase());
      if (!acc) {
        const [a] = await db.insert(accounts).values({ workspaceId: ws.id, name: q.company }).returning({ id: accounts.id, name: accounts.name });
        acc = a!; accountByName.set(q.company.toLowerCase(), acc); accountsCreated++;
      }
      const display = q.author || (q.email.endsWith("@import.invalid") ? `${q.company} (${opts.label})` : q.email.split("@")[0]!);
      if (domain && !FREE_MAIL.has(domain) && !accountByDomain.has(domain)) accountByDomain.set(domain, acc);
      const [u] = await db.insert(accountUsers).values({
        workspaceId: ws.id, accountId: acc.id, email: q.email, name: display.slice(0, 200), initials: initials(display),
      }).returning({ id: accountUsers.id, name: accountUsers.name });
      person = { id: u!.id, name: u!.name, accountId: acc.id, accountName: acc.name };
    }
    try {
      const item = await createItem({
        workspaceId: ws.id, accountId: person.accountId, accountName: person.accountName,
        submitterId: person.id, submitterName: person.name, type: q.type ?? "idea", title: q.title, body: q.body,
        source: opts.source, sourceUrl: q.url, announce: false, triage: false,
      });
      if (q.record) await db.insert(itemRecords).values({ workspaceId: ws.id, itemId: item.id, provider: "import", object: q.record.tool, recordId: q.record.key, url: item.sourceUrl });
      const init = q.featureId ? initId.get(q.featureId) : undefined;
      const area = (q.areaKey ? areaId.get(q.areaKey) : undefined) ?? init?.areaId;
      const when = q.createdAt && !Number.isNaN(Date.parse(q.createdAt)) ? new Date(q.createdAt) : null;
      await db.update(items).set({
        ...(init ? { initiativeId: init.id } : {}),
        ...(area ? { productAreaId: area, productAreaSource: "human" } : {}),
        ...(q.status !== "open" ? { status: q.status } : {}),
        // Keep the tool's date, so the Insights trends start where the history does.
        ...(when ? { createdAt: when } : {}),
      }).where(eq(items.id, item.id));
      if (q.status !== "open") {
        await db.insert(statusEvents).values({ itemId: item.id, fromStatus: "open", toStatus: q.status, reason: `Imported from ${opts.label}` });
      }
      created++;
    } catch (err) {
      if (err instanceof SubmitterBlockedError) { skipped++; continue; }
      throw err;
    }
  }
  return { created, initiatives: initsCreated, areas: areasCreated, accountsCreated, skipped };
}

// Put each planned request on the account Crumb will use: the person's own
// account when their email is known, else a colleague's by work domain. So
// the preview names the same accounts the import writes to.
export async function resolveCompanies(ws: { id: string }, plan: ImportPlan): Promise<ImportPlan> {
  const people = await db.select({ email: accountUsers.email, name: accounts.name }).from(accountUsers)
    .innerJoin(accounts, eq(accounts.id, accountUsers.accountId)).where(eq(accountUsers.workspaceId, ws.id));
  const byEmail = new Map(people.map(p => [p.email.toLowerCase(), p.name]));
  const byDomain = new Map<string, string>();
  for (const p of people) {
    const d = emailDomain(p.email);
    if (d && !FREE_MAIL.has(d) && !byDomain.has(d)) byDomain.set(d, p.name);
  }
  const requests = plan.requests.map(q => {
    const d = q.email.endsWith("@import.invalid") ? null : emailDomain(q.email);
    const company = byEmail.get(q.email) ?? (d && !FREE_MAIL.has(d) ? byDomain.get(d) : undefined) ?? q.company;
    return company === q.company ? q : { ...q, company };
  });
  return { ...plan, requests, accounts: [...new Set(requests.map(q => q.company))] };
}

export type PlanPreview = {
  counts: { requests: number; newRequests: number; initiatives: number; areas: number; accounts: number; skipped: number };
  sample: Array<{ title: string; company: string; initiative: string | null }>;
};

// What an import would bring over, with what is already in Crumb left out.
export async function previewPlan(ws: { id: string }, rawPlan: ImportPlan, source: string): Promise<PlanPreview> {
  const plan = await resolveCompanies(ws, rawPlan);
  const seen = await alreadyImported(ws.id, source, plan.requests.flatMap(q => (q.url ? [q.url] : [])));
  const known = await knownRecords(ws.id, plan);
  const name = new Map(plan.initiatives.map(i => [i.featureId, i.name]));
  return {
    counts: {
      requests: plan.requests.length,
      newRequests: plan.requests.filter(q => !(q.url && seen.has(q.url)) && !(q.record && known.has(q.record.key))).length,
      initiatives: plan.initiatives.length,
      areas: plan.areas.length,
      accounts: plan.accounts.length,
      skipped: plan.skipped.noTitle + plan.skipped.archived,
    },
    sample: plan.requests.slice(0, 5).map(q => ({ title: q.title, company: q.company, initiative: q.featureId ? name.get(q.featureId) ?? null : null })),
  };
}
