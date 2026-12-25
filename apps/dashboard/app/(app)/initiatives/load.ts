import "server-only";
import { db, initiatives, workspaceUsers } from "@crumb/db";
import { asc, eq, sql } from "drizzle-orm";
import { loopOpenSql } from "@/lib/loop-sql";
import { followerCountSql, shippedAtSql, voteArrSql } from "@/lib/roadmap";

// The initiative's customers, once each: open requests' accounts (merged ones too) and voters' accounts.
function customersSql() {
  return sql`
    SELECT g.account_id FROM items it JOIN items g ON g.id = it.id OR g.merged_into_id = it.id
    WHERE it.initiative_id = initiatives.id
      AND it.merged_into_id IS NULL
      AND ${loopOpenSql(sql`it.status`)}
    UNION
    SELECT au.account_id FROM roadmap_follows rf
    JOIN account_users au ON au.id = rf.account_user_id
    WHERE rf.initiative_id = initiatives.id`;
}

// Its open requests, one per merged group.
const openRequestsSql = sql`
  FROM items it WHERE it.initiative_id = initiatives.id AND it.merged_into_id IS NULL AND ${loopOpenSql(sql`it.status`)}`;

/** Every roadmap item with what the board shows on its card, in board order. */
export function loadBoardRows(workspaceId: string) {
  return db
    .select({
      id: initiatives.id,
      shortId: initiatives.shortId,
      name: initiatives.name,
      status: initiatives.status,
      color: initiatives.color,
      roadmapColumn: initiatives.roadmapColumn,
      roadmapOrder: initiatives.roadmapOrder,
      isPublic: initiatives.isPublic,
      createdAt: initiatives.createdAt,
      targetDate: initiatives.targetDate,
      targetQuarter: initiatives.targetQuarter,
      confidence: initiatives.confidence,
      ownerId: initiatives.ownerWorkspaceUserId,
      ownerName: workspaceUsers.name,
      // Correlated on fully-qualified raw refs, NOT ${initiatives.id}: inside
      // a raw subquery template drizzle renders an interpolated column
      // unqualified ("id"), which resolves to the subquery's own id column
      // instead of the outer initiatives.id, silently making these 0.
      followers: followerCountSql(),
      voteArr: voteArrSql(),
      shippedAt: shippedAtSql(),
      // Each customer counts once: the DISTINCT accounts with OPEN feedback in
      // this initiative, plus the accounts whose people voted for it from the
      // widget. ARR at stake is summed over that one set, so a customer who
      // both asked and voted is not counted twice. Open loops only (not
      // closed, Set aside included: lib/loop-sql), with whoever was merged into them.
      // Same fully-qualified-ref caveat as `followers` above.
      // ::bigint → mapper Number()s it (a portfolio sum can exceed int4).
      arrAtStake: sql<string>`crumb_accounts_arr(ARRAY(${customersSql()}))`,
      accountCount: sql<number>`crumb_accounts_count(ARRAY(${customersSql()}))`,
      // For the filter: who asks, how much, and about which areas.
      customerIds: sql<string[]>`ARRAY(SELECT c.account_id::text FROM (${customersSql()}) c)`,
      requestCount: sql<number>`(SELECT COUNT(*)::int ${openRequestsSql})`,
      areaIds: sql<string[]>`ARRAY(SELECT DISTINCT it.product_area_id::text ${openRequestsSql} AND it.product_area_id IS NOT NULL)`,
    })
    .from(initiatives)
    .leftJoin(workspaceUsers, eq(workspaceUsers.id, initiatives.ownerWorkspaceUserId))
    .where(eq(initiatives.workspaceId, workspaceId))
    .orderBy(asc(initiatives.roadmapOrder), asc(initiatives.seq));
}
