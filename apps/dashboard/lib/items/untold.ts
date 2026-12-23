import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { accountUsers, accounts, db, items } from "@crumb/db";
import { engDoneUntold } from "../loop";
import { loopOpenSql, notMergedSql } from "../loop-sql";
import { tellList, type TellPerson } from "./mutations";

export type UntoldRequest = { shortId: string; title: string; people: TellPerson[] };
export type ToldRequest = { shortId: string; title: string; n: number; who: string | null; at: string };

// Every read here is one workspace's own requests. A request that others were
// merged into stands for all of them.

/** Shipped requests where someone who asked hasn't heard, newest first. */
export async function untoldRequests(workspaceId: string, limit = 30): Promise<{ rows: UntoldRequest[]; more: boolean }> {
  const heads = await db.execute<{ short_id: string; title: string }>(sql`
    SELECT h.short_id, h.title FROM items h
    WHERE h.workspace_id = ${workspaceId} AND h.status = 'shipped' AND h.merged_into_id IS NULL
      AND EXISTS (
        SELECT 1 FROM items g WHERE g.workspace_id = ${workspaceId} AND (g.id = h.id OR g.merged_into_id = h.id)
          AND NOT EXISTS (
            SELECT 1 FROM customer_notifications c JOIN items ci ON ci.id = c.item_id
            WHERE (ci.id = h.id OR ci.merged_into_id = h.id) AND c.account_user_id = g.submitter_id
              AND c.kind = 'status' AND c.to_status = 'shipped'))
    ORDER BY (SELECT max(at) FROM status_events e WHERE e.item_id = h.id AND e.to_status = 'shipped') DESC NULLS LAST, h.id
    LIMIT ${limit + 1}`);
  const rows = await Promise.all([...heads].slice(0, limit).map(async (h) => ({
    shortId: h.short_id, title: h.title,
    people: ((await tellList(workspaceId, h.short_id))?.people ?? []).filter((p) => !p.told),
  })));
  return { rows: rows.filter((r) => r.people.length > 0), more: heads.length > limit };
}

export type DoneRequest = { shortId: string; title: string; who: string; ticket: string | null };

/**
 * Open requests whose linked ticket is done while the customer hasn't heard:
 * the same ones Home asks about and the inbox shows under "Ticket done, not told".
 */
export async function ticketDoneUntold(workspaceId: string, limit = 30): Promise<DoneRequest[]> {
  const rows = await db.select({
    shortId: items.shortId, title: items.title, status: items.status, person: accountUsers.name, account: accounts.name,
    externalProvider: items.externalProvider, externalStatus: items.externalStatus, ticket: items.externalTicketId, syncedAt: items.externalSyncedAt,
    notifiedAt: sql<string | null>`(SELECT MAX(cn.sent_at) FROM customer_notifications cn WHERE cn.item_id = ${items.id})`,
  })
    .from(items)
    .innerJoin(accounts, eq(accounts.id, items.accountId))
    .innerJoin(accountUsers, eq(accountUsers.id, items.submitterId))
    .where(and(eq(items.workspaceId, workspaceId), loopOpenSql(items.status), notMergedSql(items.mergedIntoId), isNotNull(items.externalProvider)))
    .orderBy(desc(items.externalSyncedAt));
  return rows
    .filter((r) => engDoneUntold({
      status: r.status, externalProvider: r.externalProvider, externalStatus: r.externalStatus,
      externalSyncedAtIso: r.syncedAt?.toISOString() ?? null,
      lastNotifiedAtIso: r.notifiedAt ? new Date(r.notifiedAt).toISOString() : null,
    }))
    .slice(0, limit)
    .map((r) => ({ shortId: r.shortId, title: r.title, who: `${r.person} at ${r.account}`, ticket: r.ticket }));
}

/** The last shipped requests whose customers were told, and how many people heard, mass messages included. */
export async function toldRequests(workspaceId: string, limit = 10): Promise<ToldRequest[]> {
  const rows = await db.execute<{ short_id: string; title: string; n: number; who: string | null; at: string }>(sql`
    WITH heard AS (
      SELECT i.id AS item_id, c.account_user_id, c.sent_at AS at
      FROM customer_notifications c JOIN items i ON i.id = c.item_id
      WHERE i.workspace_id = ${workspaceId} AND c.kind = 'status' AND c.to_status = 'shipped'
      UNION ALL
      SELECT n.item_id, r.account_user_id, coalesce(r.done_at, n.finished_at, n.created_at)
      FROM notices n JOIN notice_recipients r ON r.notice_id = n.id
      WHERE n.workspace_id = ${workspaceId} AND n.to_status = 'shipped' AND r.state = 'sent')
    SELECT h.short_id, h.title, count(DISTINCT x.account_user_id)::int AS n, min(u.name || ' at ' || a.name) AS who, max(x.at)::text AS at
    FROM heard x
    JOIN items i ON i.id = x.item_id
    JOIN account_users u ON u.id = x.account_user_id
    JOIN accounts a ON a.id = u.account_id
    JOIN items h ON h.id = coalesce(i.merged_into_id, i.id)
    WHERE h.workspace_id = ${workspaceId}
    GROUP BY h.id ORDER BY max(x.at) DESC LIMIT ${limit}`);
  return [...rows].map((r) => ({ shortId: r.short_id, title: r.title, n: r.n, who: r.n === 1 ? r.who : null, at: new Date(r.at).toISOString() }));
}
