import { sql } from "drizzle-orm";
import { db } from "@crumb/db";
import { tellList, type TellPerson } from "./mutations";

export type UntoldRequest = { shortId: string; title: string; people: TellPerson[] };
export type ToldRequest = { shortId: string; title: string; n: number; at: string };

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

/** The last shipped requests whose customers were told, and how many were. */
export async function toldRequests(workspaceId: string, limit = 10): Promise<ToldRequest[]> {
  const rows = await db.execute<{ short_id: string; title: string; n: number; at: string }>(sql`
    SELECT h.short_id, h.title, count(DISTINCT c.account_user_id)::int AS n, max(c.sent_at)::text AS at
    FROM customer_notifications c
    JOIN items i ON i.id = c.item_id
    JOIN items h ON h.id = coalesce(i.merged_into_id, i.id)
    WHERE i.workspace_id = ${workspaceId} AND h.workspace_id = ${workspaceId} AND c.kind = 'status' AND c.to_status = 'shipped'
    GROUP BY h.id ORDER BY max(c.sent_at) DESC LIMIT ${limit}`);
  return [...rows].map((r) => ({ shortId: r.short_id, title: r.title, n: r.n, at: new Date(r.at).toISOString() }));
}
