"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, accounts, accountUsers, items, statusEvents } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { can, may } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";
import { parseCsv } from "@/lib/csv";
import { readRequestRows } from "@/lib/import/requests";
import { createItem, SubmitterBlockedError } from "@/lib/items/create";

const MAX_NAME = 200;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const canManage = (user: Parameters<typeof may>[0]) => may(user, "customers.edit");

function initialsFor(source: string): string {
  const parts = source.split(/\s+|@/).filter(Boolean).slice(0, 2);
  return (parts.map(s => s[0]?.toUpperCase() ?? "").join("") || "?").slice(0, 4);
}

export type CreateAccountResult = { ok: true; id: string; name: string } | { ok: false; error: string };

export async function createAccount(formData: FormData): Promise<CreateAccountResult> {
  const { workspace, user } = await requireSession();
  if (!canManage(user)) return { ok: false, error: "Your role can't manage customers." };
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { ok: false, error: "Customer name is required." };
  if (name.length > MAX_NAME) return { ok: false, error: "Name is too long." };

  const [created] = await db
    .insert(accounts)
    .values({ workspaceId: workspace.id, name })
    .returning({ id: accounts.id, name: accounts.name });
  revalidatePath("/settings/account-mapping");
  revalidatePath("/accounts");
  return { ok: true, id: created!.id, name: created!.name };
}

export type MutationResult = { ok: true } | { ok: false; error: string };

export async function renameAccount(id: string, name: string): Promise<MutationResult> {
  const { workspace, user } = await requireSession();
  if (!canManage(user)) return { ok: false, error: "Your role can't manage customers." };
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, error: "Customer name is required." };
  if (trimmed.length > MAX_NAME) return { ok: false, error: "Name is too long." };
  const r = await db
    .update(accounts)
    .set({ name: trimmed })
    .where(and(eq(accounts.id, id), eq(accounts.workspaceId, workspace.id)))
    .returning({ id: accounts.id });
  if (r.length === 0) return { ok: false, error: "Customer not found." };
  revalidatePath("/settings/account-mapping");
  revalidatePath("/accounts");
  return { ok: true };
}

export async function deleteAccount(id: string): Promise<MutationResult> {
  const { workspace, user } = await requireSession();
  if (!canManage(user)) return { ok: false, error: "Your role can't manage customers." };

  // Deleting an account cascades to its items (FK on items.account_id) — refuse
  // when feedback exists so we never silently destroy a thread. Reassign or keep.
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(items)
    .where(and(eq(items.workspaceId, workspace.id), eq(items.accountId, id)));
  if (n > 0) return { ok: false, error: `This customer still has ${n} request${n === 1 ? "" : "s"}. Reassign or delete those first.` };

  await db.delete(accounts).where(and(eq(accounts.id, id), eq(accounts.workspaceId, workspace.id)));
  revalidatePath("/settings/account-mapping");
  revalidatePath("/accounts");
  return { ok: true };
}

// "Override user" — move a customer user (and their existing items) onto a
// different account, fixing a mis-mapping from the widget's auto-create.
export async function reassignUser(accountUserId: string, toAccountId: string): Promise<MutationResult> {
  const { workspace, user } = await requireSession();
  if (!canManage(user)) return { ok: false, error: "Your role can't manage customers." };

  const [target] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.id, toAccountId), eq(accounts.workspaceId, workspace.id)))
    .limit(1);
  if (!target) return { ok: false, error: "That customer is gone." };

  const r = await db
    .update(accountUsers)
    .set({ accountId: toAccountId })
    .where(and(eq(accountUsers.id, accountUserId), eq(accountUsers.workspaceId, workspace.id)))
    .returning({ id: accountUsers.id });
  if (r.length === 0) return { ok: false, error: "User not found." };

  // Keep items consistent with the user's new account.
  await db
    .update(items)
    .set({ accountId: toAccountId })
    .where(and(eq(items.workspaceId, workspace.id), eq(items.submitterId, accountUserId)));

  revalidatePath("/settings/account-mapping");
  revalidatePath("/accounts");
  return { ok: true };
}

// ─── CSV import ──────────────────────────────────────────────
export type ImportResult =
  | { ok: true; accountsCreated: number; usersCreated: number; usersUpdated: number; skipped: number; moved: Array<{ email: string; from: string; to: string }> }
  | { ok: false; error: string };

// Columns: account_name, email, [name]. A header row (if its first cell looks
// like a header) is skipped. dryRun counts and changes nothing.
export async function importAccountsCsv(text: string, opts: { dryRun?: boolean } = {}): Promise<ImportResult> {
  const { workspace, user } = await requireSession();
  if (!canManage(user)) return { ok: false, error: "Your role can't manage customers." };
  if (!can(await permsFor(user), "accounts.import")) return { ok: false, error: "Your role cannot import account data." };

  let rows = parseCsv(text);
  if (rows.length === 0) return { ok: false, error: "No rows found in the file." };
  const first = rows[0]!.map(c => c.trim().toLowerCase());
  if (first[0] === "account_name" || first[0] === "account" || first.includes("email")) rows = rows.slice(1);
  if (rows.length === 0) return { ok: false, error: "No data rows after the header." };
  if (rows.length > 5000) return { ok: false, error: "Too many rows (max 5000 per import)." };

  // Cache accounts by name so repeated names in the file reuse one row.
  const existingAccounts = await db
    .select({ id: accounts.id, name: accounts.name })
    .from(accounts)
    .where(eq(accounts.workspaceId, workspace.id));
  const accountByName = new Map(existingAccounts.map(a => [a.name.toLowerCase(), a.id]));

  let accountsCreated = 0, usersCreated = 0, usersUpdated = 0, skipped = 0;
  const moved: Array<{ email: string; from: string; to: string }> = [];
  const seen = new Set<string>();
  for (const cols of rows) {
    const accountName = (cols[0] ?? "").trim();
    const email = (cols[1] ?? "").trim().toLowerCase();
    const name = (cols[2] ?? "").trim();
    if (!accountName || accountName.length > MAX_NAME || !EMAIL_RE.test(email)) { skipped++; continue; }

    let accountId = accountByName.get(accountName.toLowerCase());
    if (!accountId) {
      accountId = opts.dryRun ? `new:${accountsCreated}`
        : (await db.insert(accounts).values({ workspaceId: workspace.id, name: accountName }).returning({ id: accounts.id }))[0]!.id;
      accountByName.set(accountName.toLowerCase(), accountId);
      accountsCreated++;
    }

    const display = name || email.split("@")[0]!;
    const [existing] = await db
      .select({ id: accountUsers.id, accountId: accountUsers.accountId, accountName: accounts.name })
      .from(accountUsers).innerJoin(accounts, eq(accounts.id, accountUsers.accountId))
      .where(and(eq(accountUsers.workspaceId, workspace.id), eq(accountUsers.email, email)))
      .limit(1);
    if (existing) {
      if (existing.accountId !== accountId) moved.push({ email, from: existing.accountName, to: accountName });
      // A row without a name keeps the one they have.
      if (!opts.dryRun) await db.update(accountUsers).set({ accountId, ...(name ? { name } : {}) }).where(eq(accountUsers.id, existing.id));
      usersUpdated++;
    } else {
      // The same address twice in a preview is one new person.
      if (seen.has(email)) { usersUpdated++; continue; }
      seen.add(email);
      if (!opts.dryRun) await db.insert(accountUsers).values({
        workspaceId: workspace.id,
        accountId,
        email,
        name: display,
        initials: initialsFor(name || email),
      });
      usersCreated++;
    }
  }

  if (!opts.dryRun) {
    revalidatePath("/settings/account-mapping");
    revalidatePath("/accounts");
  }
  return { ok: true, accountsCreated, usersCreated, usersUpdated, skipped, moved };
}

// ─── Import requests from another tool ──────────────────────
export type ImportRequestsResult =
  | { ok: true; created: number; skipped: number; accountsCreated: number; columns: string[] }
  | { ok: false; error: string };

// A CSV export from Canny, Featurebase, UserVoice or similar: one request per
// row, filed under the author's account (an existing person by email, or a new
// one under the company column or the email's domain). Imported requests never
// email anyone: source "import" is not one Crumb notifies.
export async function importRequestsCsv(text: string): Promise<ImportRequestsResult> {
  const { workspace, user } = await requireSession();
  if (!canManage(user)) return { ok: false, error: "Your role can't import requests." };
  if (!can(await permsFor(user), "accounts.import")) return { ok: false, error: "Your role cannot import account data." };
  const { map, requests, skipped } = readRequestRows(parseCsv(text));
  if (map.title == null || map.email == null) {
    return { ok: false, error: "The file needs a title column and an author email column (for example Title and Author Email)." };
  }
  if (requests.length === 0) return { ok: false, error: "No rows with a title and a valid email." };
  if (requests.length > 2000) return { ok: false, error: "Too many rows (max 2000 per import)." };

  const accountByName = new Map(
    (await db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(eq(accounts.workspaceId, workspace.id)))
      .map(a => [a.name.toLowerCase(), { id: a.id, name: a.name }]),
  );
  let created = 0, accountsCreated = 0, blocked = 0;
  for (const r of requests) {
    let [person] = await db
      .select({ id: accountUsers.id, name: accountUsers.name, accountId: accountUsers.accountId, accountName: accounts.name })
      .from(accountUsers).innerJoin(accounts, eq(accounts.id, accountUsers.accountId))
      .where(and(eq(accountUsers.workspaceId, workspace.id), eq(accountUsers.email, r.email)))
      .limit(1);
    if (!person) {
      const accountName = (r.company || r.email.split("@")[1]!).slice(0, MAX_NAME);
      let acc = accountByName.get(accountName.toLowerCase());
      if (!acc) {
        const [a] = await db.insert(accounts).values({ workspaceId: workspace.id, name: accountName }).returning({ id: accounts.id, name: accounts.name });
        acc = a!; accountByName.set(accountName.toLowerCase(), acc); accountsCreated++;
      }
      const display = r.author || r.email.split("@")[0]!;
      const [u] = await db.insert(accountUsers).values({
        workspaceId: workspace.id, accountId: acc.id, email: r.email, name: display, initials: initialsFor(r.author || r.email),
      }).returning({ id: accountUsers.id, name: accountUsers.name });
      person = { id: u!.id, name: u!.name, accountId: acc.id, accountName: acc.name };
    }
    try {
      const item = await createItem({
        workspaceId: workspace.id, accountId: person.accountId, accountName: person.accountName,
        submitterId: person.id, submitterName: person.name, type: r.type, title: r.title, body: r.body,
        source: "import", announce: false, triage: false,
      });
      if (r.status !== "open") {
        await db.update(items).set({ status: r.status }).where(eq(items.id, item.id));
        await db.insert(statusEvents).values({ itemId: item.id, fromStatus: "open", toStatus: r.status, reason: "Imported" });
      }
      created++;
    } catch (err) {
      if (err instanceof SubmitterBlockedError) { blocked++; continue; }
      throw err;
    }
  }
  revalidatePath("/inbox");
  revalidatePath("/settings/account-mapping");
  return { ok: true, created, skipped: skipped + blocked, accountsCreated, columns: Object.keys(map) };
}
