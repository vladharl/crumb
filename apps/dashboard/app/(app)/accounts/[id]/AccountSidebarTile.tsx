import { db, accountUsers, accounts, items } from "@crumb/db";
import { and, eq, sql } from "drizzle-orm";
import { getActiveSession } from "@/lib/server";
import { PeopleCard } from "./PeopleCard";
import { AccountHierarchyCard, type HierarchyData } from "./AccountHierarchyCard";
import { getPerms } from "@/lib/permissions-server";
import { can } from "@/lib/permissions";
import { maskArrDeep } from "@/lib/arr-mask";

async function loadHierarchy(workspaceId: string, accountId: string, hideArr: boolean): Promise<HierarchyData | null> {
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
async function loadRequesters(workspaceId: string, accountId: string) {
  return db
    .select({
      id: accountUsers.id,
      name: accountUsers.name,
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

export async function AccountSidebarTile({ accountId }: { accountId: string }) {
  const { workspace, user } = await getActiveSession();
  const hideArr = !can(await getPerms(), "arr.view");
  const [requesters, rawHierarchy] = await Promise.all([
    loadRequesters(workspace.id, accountId),
    loadHierarchy(workspace.id, accountId, hideArr),
  ]);
  const hierarchy = rawHierarchy && hideArr ? maskArrDeep(rawHierarchy) : rawHierarchy;

  return (
    <div className="col gap-4">
      {hierarchy && <AccountHierarchyCard accountId={accountId} data={hierarchy} canEdit={user.role === "admin" || user.role === "pm"} />}
      <PeopleCard people={requesters} canUnblock={user.role === "admin"} canEdit={user.role === "admin" || user.role === "pm"} />
    </div>
  );
}
