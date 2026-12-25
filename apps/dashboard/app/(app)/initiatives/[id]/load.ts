import "server-only";
import { accounts, accountUsers, db, initiatives, items, workspaceUsers, type Workspace } from "@crumb/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { usageAnalyticsAllowed } from "@/lib/entitlements";
import { statusMix } from "@/lib/insights/status-mix";
import { notMergedSql } from "@/lib/loop-sql";
import { followerCountSql, shippedAtSql } from "@/lib/roadmap";
import { adoptionAround } from "@/lib/usage/signals";

// What a roadmap item's page shows, for its tiles and for lib/mcp.

export async function loadHeader(workspaceId: string, id: string) {
  const [row] = await db
    .select({
      id: initiatives.id,
      shortId: initiatives.shortId,
      name: initiatives.name,
      description: initiatives.description,
      internalNotes: initiatives.internalNotes,
      status: initiatives.status,
      color: initiatives.color,
      createdAt: initiatives.createdAt,
      updatedAt: initiatives.updatedAt,
      ownerWorkspaceUserId: initiatives.ownerWorkspaceUserId,
      trackedEventNames: initiatives.trackedEventNames,
      roadmapColumn: initiatives.roadmapColumn,
      isPublic: initiatives.isPublic,
      targetQuarter: initiatives.targetQuarter,
      targetDate: initiatives.targetDate,
      confidence: initiatives.confidence,
      // Everyone a public move emails, as on the board.
      followers: followerCountSql(),
      ownerName: workspaceUsers.name,
      ownerInitials: workspaceUsers.initials,
    })
    .from(initiatives)
    .leftJoin(workspaceUsers, eq(workspaceUsers.id, initiatives.ownerWorkspaceUserId))
    .where(and(eq(initiatives.workspaceId, workspaceId), eq(initiatives.id, id)))
    .limit(1);
  if (!row) return null;

  // Unmerged items only; the KPIs below add up to the total.
  const statsRows = await db
    .select({ status: items.status, count: sql<number>`COUNT(*)::int` })
    .from(items)
    .where(and(eq(items.initiativeId, id), notMergedSql(items.mergedIntoId)))
    .groupBy(items.status);
  const stats = statusMix(statsRows);

  return { initiative: row, stats, total: stats.total };
}

// Merged duplicates are left out, as in the header's count: the inbox folds
// them under the request they were merged into.
export async function loadFeedback(workspaceId: string, initiativeId: string) {
  return db
    .select({
      id: items.id,
      shortId: items.shortId,
      title: items.title,
      type: items.type,
      status: items.status,
      createdAt: items.createdAt,
      accountName: accounts.name,
      submitterName: accountUsers.name,
    })
    .from(items)
    .innerJoin(accounts, eq(accounts.id, items.accountId))
    .innerJoin(accountUsers, eq(accountUsers.id, items.submitterId))
    .where(and(eq(items.workspaceId, workspaceId), eq(items.initiativeId, initiativeId), notMergedSql(items.mergedIntoId)))
    .orderBy(desc(items.updatedAt));
}

// Quantitative "did it work?" for a shipped initiative — closes crumb's loop.
// Compares adoption of the initiative's tracked events in equal windows
// before/after it shipped, alongside the sentiment shift of its feedback.
// Hidden unless the workspace is entitled, the initiative is shipped, and it
// has trackedEventNames configured.
export async function loadImpact(workspace: Workspace, id: string) {
  if (!usageAnalyticsAllowed(workspace)) return null;

  const [ini] = await db
    .select({
      trackedEventNames: initiatives.trackedEventNames,
      // When it shipped (null until then), as the board and public roadmap
      // date it, so naming tracked events afterwards doesn't move the split.
      shippedAt: shippedAtSql(),
    })
    .from(initiatives)
    .where(and(eq(initiatives.workspaceId, workspace.id), eq(initiatives.id, id)))
    .limit(1);

  if (!ini?.shippedAt) return null;
  const names = ini.trackedEventNames ?? [];
  if (names.length === 0) return null;

  const pivot = ini.shippedAt;
  const at = sql`${pivot.toISOString()}::timestamptz`; // raw SQL takes no Date
  // Equal windows: an item that shipped 5 days ago is compared with the 5 days before it.
  const days = Math.min(30, Math.floor((Date.now() - pivot.getTime()) / 86_400_000));
  if (days < 1) return null;
  const adoption = await adoptionAround({ workspaceId: workspace.id, eventNames: names, pivot, windowDays: days });

  // Sentiment of this initiative's feedback, the same days before vs after the ship.
  const sentRows = (await db.execute(sql`
    SELECT
      AVG(ai_sentiment) FILTER (
        WHERE created_at >= ${at} - make_interval(days => ${days}) AND created_at < ${at}
      ) AS before_s,
      AVG(ai_sentiment) FILTER (
        WHERE created_at >= ${at} AND created_at < ${at} + make_interval(days => ${days})
      ) AS after_s
    FROM items
    WHERE initiative_id = ${id} AND merged_into_id IS NULL
  `)) as unknown as Array<{ before_s: number | string | null; after_s: number | string | null }>;
  const beforeS = sentRows[0]?.before_s != null ? Number(sentRows[0].before_s) : null;
  const afterS = sentRows[0]?.after_s != null ? Number(sentRows[0].after_s) : null;

  // Nothing to say if there's neither adoption nor sentiment signal.
  if (!adoption && beforeS == null && afterS == null) return null;
  return { names, days, adoption, beforeS, afterS };
}
