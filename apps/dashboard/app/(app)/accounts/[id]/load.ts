import "server-only";
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { accounts, accountUsers, db, items, statusEvents } from "@crumb/db";
import { askedBySql } from "@/lib/asker-sql";
import { statusMix } from "@/lib/insights/status-mix";
import type { HierarchyData } from "./AccountHierarchyCard";

// What a customer's page shows, read here for its tiles and for the MCP tool
// that answers the same (lib/mcp/customer-tools).

const main = alias(items, "main");

export async function loadHero(workspaceId: string, accountId: string) {
  const [account] = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, accountId)))
    .limit(1);
  if (!account) return null;

  const [statsRows, [{ count: requesterCount }]] = await Promise.all([
    db
      .select({ status: main.status, count: sql<number>`COUNT(DISTINCT ${main.id})::int` })
      .from(items)
      // A request merged into another one counts as that one, once.
      .innerJoin(main, eq(main.id, sql`COALESCE(${items.mergedIntoId}, ${items.id})`))
      .where(eq(items.accountId, accountId))
      .groupBy(main.status),
    db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(accountUsers)
      // Someone imported from a CRM who never wrote doesn't count.
      .where(and(eq(accountUsers.accountId, accountId), sql`(EXISTS (SELECT 1 FROM items w WHERE w.submitter_id = account_users.id)
        OR EXISTS (SELECT 1 FROM replies w WHERE w.account_user_id = account_users.id))`)),
  ]);

  return { account, stats: statusMix(statsRows), requesterCount };
}

export async function loadHierarchy(workspaceId: string, accountId: string, hideArr: boolean): Promise<HierarchyData | null> {
  const all = await db.select({
    id: accounts.id, name: accounts.name, level: accounts.level, parentId: accounts.parentAccountId,
    rollup: sql<string>`crumb_account_rollup(${accounts.id})`,
  }).from(accounts).where(eq(accounts.workspaceId, workspaceId));
  const me = all.find(a => a.id === accountId);
  if (!me) return null;
  // Everything under this account can't be its parent.
  const under = new Set([accountId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const a of all) if (a.parentId && under.has(a.parentId) && !under.has(a.id)) { under.add(a.id); grew = true; }
  }
  return {
    level: me.level,
    parentId: me.parentId,
    rollupArrCents: Number(me.rollup),
    children: all.filter(a => a.parentId === accountId && a.id !== accountId)
      .map(a => ({ id: a.id, name: a.name, level: a.level, rollupArrCents: Number(a.rollup) }))
      // Without ARR they go by name, so the order shows no revenue rank.
      .sort((a, b) => (hideArr ? 0 : b.rollupArrCents - a.rollupArrCents) || a.name.localeCompare(b.name)),
    parentOptions: all.filter(a => !under.has(a.id) && a.level !== "location")
      .map(a => ({ value: a.id, label: a.name })).sort((a, b) => a.label.localeCompare(b.label)),
  };
}

// A request merged into another one counts as that one, like the account hero. People blocked
// by Mark as spam come first: their spam was deleted, so they'd otherwise sink
// off the list, and their Unblock with them.
// ponytail: the first 500 by requests; a customer with more needs a search here.
export async function loadRequesters(workspaceId: string, accountId: string) {
  return db
    .select({
      id: accountUsers.id,
      name: accountUsers.name,
      email: accountUsers.email,
      initials: accountUsers.initials,
      role: accountUsers.role,
      blocked: sql<boolean>`${accountUsers.blockedAt} IS NOT NULL`,
      count: sql<number>`COUNT(DISTINCT COALESCE(${items.mergedIntoId}, ${items.id}))::int`,
    })
    .from(accountUsers)
    .leftJoin(items, eq(items.submitterId, accountUsers.id))
    .where(and(eq(accountUsers.workspaceId, workspaceId), eq(accountUsers.accountId, accountId)))
    .groupBy(accountUsers.id)
    .orderBy(sql`${accountUsers.blockedAt} IS NULL`, sql`COUNT(DISTINCT COALESCE(${items.mergedIntoId}, ${items.id})) DESC`, accountUsers.name)
    .limit(500);
}

const DAYS = 90;

// What this account asked for that shipped in the last 90 days, and what is in
// progress or planned, as text for a renewal or QBR email. Null: nothing to say.
export async function loadRecap(workspaceId: string, accountId: string): Promise<string | null> {
  const since = new Date(Date.now() - DAYS * 86_400_000);
  // Their requests, once each: one merged into another customer's counts as that one, under their own title.
  const mine = and(eq(items.workspaceId, workspaceId), isNull(items.mergedIntoId), askedBySql(sql`items`, sql`${accountId}::uuid`));
  const title = sql<string>`CASE WHEN items.account_id = ${accountId}::uuid THEN items.title
    ELSE (SELECT g.title FROM items g WHERE g.merged_into_id = items.id AND g.account_id = ${accountId}::uuid ORDER BY g.seq LIMIT 1) END`;
  const [[account], shipped, moving] = await Promise.all([
    db.select({ name: accounts.name }).from(accounts)
      .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, accountId))).limit(1),
    db.selectDistinct({ id: items.id, title }).from(items)
      .innerJoin(statusEvents, eq(statusEvents.itemId, items.id))
      .where(and(mine, eq(items.status, "shipped"), eq(statusEvents.toStatus, "shipped"), gte(statusEvents.at, since))),
    db.select({ title, status: items.status }).from(items)
      .where(and(mine, inArray(items.status, ["progress", "planned"])))
      .orderBy(desc(items.createdAt)).limit(20),
  ]);
  if (!account || (shipped.length === 0 && moving.length === 0)) return null;

  const section = (label: string, titles: string[]) =>
    titles.length ? `${label} (${titles.length}):\n${titles.map((t) => `- ${t}`).join("\n")}` : "";
  return [
    `Here is where ${account.name}'s requests stand:`,
    section(`Shipped in the last ${DAYS} days`, shipped.map((s) => s.title)),
    section("In progress", moving.filter((m) => m.status === "progress").map((m) => m.title)),
    section("Planned", moving.filter((m) => m.status === "planned").map((m) => m.title)),
  ].filter(Boolean).join("\n\n");
}
