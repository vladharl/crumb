import { Avatar, Card, CardHead, Pill, STATUS_LABELS } from "@crumb/ui";
import { db, accountUsers, accounts, items } from "@crumb/db";
import { and, eq, sql } from "drizzle-orm";
import { getActiveSession } from "@/lib/server";
import { notMergedSql } from "@/lib/loop-sql";
import { statusMix } from "@/lib/insights/status-mix";
import { UnblockButton } from "./UnblockButton";
import { LangPick } from "./LangPick";
import { LANG_NAMES, type CustomerLang } from "@/lib/email/customer-i18n";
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

// Both cards count unmerged items only, like the account hero. People blocked
// by Mark as spam come first: their spam was deleted, so they'd otherwise sink
// off the list, and their Unblock with them.
// ponytail: past 5 blocked people on one account, the rest only unblock in SQL.
async function loadRequesters(workspaceId: string, accountId: string) {
  return db
    .select({
      id: accountUsers.id,
      name: accountUsers.name,
      initials: accountUsers.initials,
      role: accountUsers.role,
      blockedAt: accountUsers.blockedAt,
      locale: accountUsers.locale,
      count: sql<number>`COUNT(${items.id})::int`,
    })
    .from(accountUsers)
    .leftJoin(items, and(eq(items.submitterId, accountUsers.id), notMergedSql(items.mergedIntoId)))
    .where(and(eq(accountUsers.workspaceId, workspaceId), eq(accountUsers.accountId, accountId)))
    .groupBy(accountUsers.id)
    .orderBy(sql`${accountUsers.blockedAt} IS NULL`, sql`COUNT(${items.id}) DESC`)
    .limit(5);
}

async function loadStatusMix(workspaceId: string, accountId: string) {
  const rows = await db
    .select({ status: items.status, count: sql<number>`COUNT(*)::int` })
    .from(items)
    .where(and(eq(items.workspaceId, workspaceId), eq(items.accountId, accountId), notMergedSql(items.mergedIntoId)))
    .groupBy(items.status);
  return statusMix(rows);
}

export async function AccountSidebarTile({ accountId }: { accountId: string }) {
  const { workspace, user } = await getActiveSession();
  const hideArr = !can(await getPerms(), "arr.view");
  const [requesters, stats, rawHierarchy] = await Promise.all([
    loadRequesters(workspace.id, accountId),
    loadStatusMix(workspace.id, accountId),
    loadHierarchy(workspace.id, accountId, hideArr),
  ]);
  const hierarchy = rawHierarchy && hideArr ? maskArrDeep(rawHierarchy) : rawHierarchy;

  return (
    <div className="col gap-4">
      {hierarchy && <AccountHierarchyCard accountId={accountId} data={hierarchy} canEdit={user.role === "admin" || user.role === "pm"} />}
      <Card>
        <CardHead title="Top requesters" />
        <div className="card-body col gap-3">
          {requesters.length === 0 && (
            <span className="text-sm muted">No users yet from this account.</span>
          )}
          {requesters.map(r => (
            <div key={r.id} className="row gap-3 center">
              <Avatar size="sm">{r.initials}</Avatar>
              <div className="col grow">
                <span className="fw-med text-sm">{r.name}</span>
                <span className="row gap-2 center">
                  <span className="text-xs muted">{r.role === "admin" ? "Admin" : "Member"}</span>
                  {r.blockedAt && (
                    <Pill variant="rust" title="Marked as spam: their new feedback and email replies are turned away.">Blocked</Pill>
                  )}
                </span>
              </div>
              {r.blockedAt && user.role === "admin" && <UnblockButton accountUserId={r.id} name={r.name} />}
              {user.role === "admin" || user.role === "pm"
                ? <LangPick accountUserId={r.id} name={r.name} value={r.locale} />
                : r.locale && <span className="text-xs muted">{LANG_NAMES[r.locale as CustomerLang] ?? r.locale}</span>}
              <span className="text-xs muted">{r.count} {r.count === 1 ? "item" : "items"}</span>
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <CardHead title="Status mix" />
        <div className="card-body col gap-2">
          {[
            ["Open / In review",  stats.open],
            ["Planned / In progress", stats.progress],
            [STATUS_LABELS.shipped,  stats.shipped],
            [STATUS_LABELS.declined, stats.declined],
            [STATUS_LABELS.deferred, stats.deferred],
          ].map(([l, n]) => (
            <div key={l as string} className="row gap-3 center">
              <span className="text-sm grow">{l}</span>
              <span className="text-xs muted mono">{n as number}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
