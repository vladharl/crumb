import { db, initiatives, workspaceUsers } from "@crumb/db";
import { asc, eq, sql } from "drizzle-orm";
import { getActiveSession } from "@/lib/server";
import { getPerms } from "@/lib/permissions-server";
import { can } from "@/lib/permissions";
import { maskArrDeep } from "@/lib/arr-mask";
import { loopOpenSql } from "@/lib/loop-sql";
import { followerCountSql, shippedAtSql, voteArrSql } from "@/lib/roadmap";
import { InitiativesBoard, type BoardItem } from "./InitiativesBoard";

// The initiative's customers, once each: open requests' accounts and voters' accounts.
function customersSql() {
  return sql`
    SELECT it.account_id FROM items it
    WHERE it.initiative_id = initiatives.id
      AND it.merged_into_id IS NULL
      AND ${loopOpenSql(sql`it.status`)}
    UNION
    SELECT au.account_id FROM roadmap_follows rf
    JOIN account_users au ON au.id = rf.account_user_id
    WHERE rf.initiative_id = initiatives.id`;
}

export async function InitiativesBoardTile() {
  const { workspace, user } = await getActiveSession();

  const rows = await db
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
      // closed, Set aside included: lib/loop-sql); merged dupes excluded.
      // Same fully-qualified-ref caveat as `followers` above.
      // ::bigint → mapper Number()s it (a portfolio sum can exceed int4).
      arrAtStake: sql<string>`(
        SELECT COALESCE(SUM(a.arr_cents), 0)::bigint FROM (${customersSql()}) g JOIN accounts a ON a.id = g.account_id
      )`,
      accountCount: sql<number>`(SELECT COUNT(*)::int FROM (${customersSql()}) g)`,
    })
    .from(initiatives)
    .leftJoin(workspaceUsers, eq(workspaceUsers.id, initiatives.ownerWorkspaceUserId))
    .where(eq(initiatives.workspaceId, workspace.id))
    .orderBy(asc(initiatives.roadmapOrder), asc(initiatives.seq));

  const initial: BoardItem[] = rows.map(r => ({
    id: r.id,
    shortId: r.shortId,
    name: r.name,
    status: r.status,
    color: r.color,
    column: (r.roadmapColumn as BoardItem["column"]) ?? null,
    order: r.roadmapOrder ?? 0,
    isPublic: r.isPublic,
    followers: r.followers,
    voteArrCents: Number(r.voteArr),
    arrAtStakeCents: Number(r.arrAtStake),
    accountCount: r.accountCount,
    ownerName: r.ownerName ?? null,
    createdAt: r.createdAt.toISOString(),
    targetDate: r.targetDate?.toISOString().slice(0, 10) ?? null,
    targetQuarter: r.targetQuarter,
    shippedAt: r.shippedAt?.toISOString() ?? null,
  }));

  const canManage = user.role === "admin" || user.role === "pm";
  // A role without "See ARR" gets stand-ins (lib/arr-mask).
  const shown = can(await getPerms(), "arr.view") ? initial : maskArrDeep(initial);
  return <InitiativesBoard initial={shown} canManage={canManage} />;
}
