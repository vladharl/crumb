"use server";

import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, accounts, accountUsers, initiatives, items, productAreas, statusEvents, workspaces } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { createItem, SubmitterBlockedError } from "@/lib/items/create";
import { fetchProductboard, planImport, ProductboardAuthError, type ImportPlan } from "@/lib/import/productboard";
import { log } from "@/lib/log";
import { can } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";

// Import from Productboard (Settings, Accounts, Import from Productboard). The
// token is used for this call only and never stored. Preview runs the whole
// plan and writes nothing; Import writes it.

export type PreviewResult =
  | { ok: true; counts: { requests: number; newRequests: number; initiatives: number; areas: number; accounts: number; skipped: number };
      sample: Array<{ title: string; company: string; initiative: string | null }> }
  | { ok: false; error: string };
export type ImportResult =
  | { ok: true; created: number; initiatives: number; areas: number; accountsCreated: number; skipped: number }
  | { ok: false; error: string };

const MAX_REQUESTS = 5000;

async function load(token: string): Promise<{ plan: ImportPlan } | { error: string }> {
  const t = token.trim();
  if (!t || t.length > 4000 || /\s/.test(t)) return { error: "Paste a Productboard API token (Productboard, Workspace settings, Integrations, Public API)." };
  try {
    return { plan: planImport(await fetchProductboard(t)) };
  } catch (err) {
    if (err instanceof ProductboardAuthError) return { error: "Productboard didn't accept that token. Check it is a Public API token for this workspace." };
    log.warn("productboard fetch failed", { scope: "crumb/productboard", err });
    return { error: "Productboard didn't answer. Try again in a minute." };
  }
}

async function gate() {
  const { workspace, user } = await requireSession();
  if (user.role !== "admin" && user.role !== "pm") return null;
  if (!can(await permsFor(user), "accounts.import")) return null;
  return workspace;
}

// Notes already imported: an item whose source URL is the note's URL.
async function alreadyImported(workspaceId: string, urls: string[]): Promise<Set<string>> {
  if (urls.length === 0) return new Set();
  const rows = await db.select({ url: items.sourceUrl }).from(items)
    .where(and(eq(items.workspaceId, workspaceId), eq(items.source, "productboard"), isNotNull(items.sourceUrl), inArray(items.sourceUrl, urls)));
  return new Set(rows.map(r => r.url!));
}

export async function previewProductboard(token: string): Promise<PreviewResult> {
  const ws = await gate();
  if (!ws) return { ok: false, error: "Your role cannot import from Productboard." };
  const r = await load(token);
  if ("error" in r) return { ok: false, error: r.error };
  const { plan } = r;
  const seen = await alreadyImported(ws.id, plan.requests.flatMap(q => (q.url ? [q.url] : [])));
  const name = new Map(plan.initiatives.map(i => [i.featureId, i.name]));
  return {
    ok: true,
    counts: {
      requests: plan.requests.length,
      newRequests: plan.requests.filter(q => !q.url || !seen.has(q.url)).length,
      initiatives: plan.initiatives.length,
      areas: plan.areas.length,
      accounts: plan.accounts.length,
      skipped: plan.skipped.noTitle + plan.skipped.archived,
    },
    sample: plan.requests.slice(0, 5).map(q => ({ title: q.title, company: q.company, initiative: q.featureId ? name.get(q.featureId) ?? null : null })),
  };
}

const initials = (s: string) => (s.split(/\s+|@/).filter(Boolean).slice(0, 2).map(x => x[0]!.toUpperCase()).join("") || "?").slice(0, 4);

export async function importProductboard(token: string): Promise<ImportResult> {
  const ws = await gate();
  if (!ws) return { ok: false, error: "Your role cannot import from Productboard." };
  const r = await load(token);
  if ("error" in r) return { ok: false, error: r.error };
  const { plan } = r;
  if (plan.requests.length > MAX_REQUESTS) return { ok: false, error: `Productboard has ${plan.requests.length} notes; this import takes up to ${MAX_REQUESTS}. Archive old notes first, or ask us to raise it.` };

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
  const seen = await alreadyImported(ws.id, plan.requests.flatMap(q => (q.url ? [q.url] : [])));
  let created = 0, accountsCreated = 0, skipped = plan.skipped.noTitle + plan.skipped.archived;
  for (const q of plan.requests) {
    if (q.url && seen.has(q.url)) { skipped++; continue; }
    let [person] = await db
      .select({ id: accountUsers.id, name: accountUsers.name, accountId: accountUsers.accountId, accountName: accounts.name })
      .from(accountUsers).innerJoin(accounts, eq(accounts.id, accountUsers.accountId))
      .where(and(eq(accountUsers.workspaceId, ws.id), eq(accountUsers.email, q.email))).limit(1);
    if (!person) {
      let acc = accountByName.get(q.company.toLowerCase());
      if (!acc) {
        const [a] = await db.insert(accounts).values({ workspaceId: ws.id, name: q.company }).returning({ id: accounts.id, name: accounts.name });
        acc = a!; accountByName.set(q.company.toLowerCase(), acc); accountsCreated++;
      }
      const display = q.author || (q.email.endsWith("@import.invalid") ? `${q.company} (Productboard)` : q.email.split("@")[0]!);
      const [u] = await db.insert(accountUsers).values({
        workspaceId: ws.id, accountId: acc.id, email: q.email, name: display.slice(0, 200), initials: initials(display),
      }).returning({ id: accountUsers.id, name: accountUsers.name });
      person = { id: u!.id, name: u!.name, accountId: acc.id, accountName: acc.name };
    }
    try {
      const item = await createItem({
        workspaceId: ws.id, accountId: person.accountId, accountName: person.accountName,
        submitterId: person.id, submitterName: person.name, type: "idea", title: q.title, body: q.body,
        source: "productboard", sourceUrl: q.url, announce: false, triage: false,
      });
      const init = q.featureId ? initId.get(q.featureId) : undefined;
      const when = q.createdAt && !Number.isNaN(Date.parse(q.createdAt)) ? new Date(q.createdAt) : null;
      await db.update(items).set({
        ...(init ? { initiativeId: init.id } : {}),
        ...(init?.areaId ? { productAreaId: init.areaId, productAreaSource: "human" } : {}),
        ...(q.status !== "open" ? { status: q.status } : {}),
        // Keep Productboard's date, so the Insights trends start where the history does.
        ...(when ? { createdAt: when } : {}),
      }).where(eq(items.id, item.id));
      if (q.status !== "open") {
        await db.insert(statusEvents).values({ itemId: item.id, fromStatus: "open", toStatus: q.status, reason: "Imported from Productboard" });
      }
      created++;
    } catch (err) {
      if (err instanceof SubmitterBlockedError) { skipped++; continue; }
      throw err;
    }
  }
  revalidatePath("/inbox");
  revalidatePath("/initiatives");
  revalidatePath("/areas");
  revalidatePath("/settings/account-mapping");
  return { ok: true, created, initiatives: initsCreated, areas: areasCreated, accountsCreated, skipped };
}
