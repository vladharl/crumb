import { accounts, db, initiatives, productAreas, workspaceUsers } from "@crumb/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getActiveSession } from "@/lib/server";
import { getPerms } from "@/lib/permissions-server";
import { can, may } from "@/lib/permissions";
import { maskArrDeep } from "@/lib/arr-mask";
import { loopOpenSql } from "@/lib/loop-sql";
import { followerCountSql, shippedAtSql, voteArrSql } from "@/lib/roadmap";
import { filterable } from "@/lib/account-filters";
import { listFields } from "@/lib/custom-fields-db";
import { loadViews, mayShare, shareWith } from "@/lib/views/db";
import { valuesOf, type RoadmapLists } from "@/lib/views/roadmap";
import { InitiativesBoard, type BoardItem } from "./InitiativesBoard";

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

export async function InitiativesBoardTile() {
  const session = await getActiveSession();
  const { workspace, user } = session;

  const rowsQuery = db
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
    .where(eq(initiatives.workspaceId, workspace.id))
    .orderBy(asc(initiatives.roadmapOrder), asc(initiatives.seq));

  const [rows, areas, team, everyone, accountFields, views, perms] = await Promise.all([
    rowsQuery,
    db.select({ id: productAreas.id, name: productAreas.name, parentId: productAreas.parentId }).from(productAreas)
      .where(eq(productAreas.workspaceId, workspace.id)).orderBy(asc(productAreas.position), asc(productAreas.name)),
    shareWith(session),
    db.select({ id: workspaceUsers.id, name: workspaceUsers.name }).from(workspaceUsers)
      .where(eq(workspaceUsers.workspaceId, workspace.id)).orderBy(asc(workspaceUsers.name)),
    listFields(workspace.id, "account"),
    loadViews(session, "roadmap"),
    getPerms(),
  ]);
  const askingIds = [...new Set(rows.flatMap(r => r.customerIds))];
  const asking = askingIds.length === 0 ? [] : await db
    .select({ id: accounts.id, name: accounts.name, renewalDate: accounts.renewalDate, customValues: accounts.customValues })
    .from(accounts).where(and(eq(accounts.workspaceId, workspace.id), inArray(accounts.id, askingIds))).orderBy(asc(accounts.name));

  const nowMs = Date.now();
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const customer = new Map(asking.map(a => [a.id, a]));
  const area = new Map(areas.map(a => [a.id, a]));
  const fields = accountFields.filter(filterable);
  // A request in an area is in the areas above it too.
  const withParents = (ids: string[]) => {
    const out = new Set<string>();
    for (const id of ids) for (let a = area.get(id); a && !out.has(a.id); a = a.parentId ? area.get(a.parentId) : undefined) out.add(a.id);
    return [...out];
  };
  const soonest = (ids: string[]) => {
    const ms = ids.flatMap(id => {
      const d = customer.get(id)?.renewalDate;
      return d && d.toISOString().slice(0, 10) >= today ? [d.getTime()] : [];
    });
    return ms.length ? Math.min(...ms) : null;
  };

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
    ownerId: r.ownerId,
    ownerName: r.ownerName ?? null,
    confidence: r.confidence,
    requestCount: r.requestCount,
    customerIds: r.customerIds,
    areaIds: withParents(r.areaIds),
    nextRenewalMs: soonest(r.customerIds),
    fields: r.customerIds.length === 0 ? {} : Object.fromEntries(fields.map(f => [f.id, valuesOf(r.customerIds.map(id => customer.get(id)?.customValues?.[f.id]))])),
    createdAt: r.createdAt.toISOString(),
    targetDate: r.targetDate?.toISOString().slice(0, 10) ?? null,
    targetQuarter: r.targetQuarter,
    shippedAt: r.shippedAt?.toISOString() ?? null,
  }));

  const lists: RoadmapLists = {
    people: everyone.filter(p => p.id !== user.id).map(p => ({ value: p.id, label: p.name })),
    areas: areas.map(a => ({ value: a.id, label: a.parentId && area.has(a.parentId) ? `${area.get(a.parentId)!.name}: ${a.name}` : a.name })),
    customers: asking.map(a => ({ value: a.id, label: a.name })),
    fields,
    renewals: asking.some(a => a.renewalDate !== null),
  };
  // A role without "See ARR" gets stand-ins (lib/arr-mask).
  const arrHidden = !can(perms, "arr.view");
  return (
    <InitiativesBoard
      initial={arrHidden ? maskArrDeep(initial) : initial}
      canManage={may(user, "roadmap.edit")}
      lists={lists}
      views={views}
      team={team}
      canShare={mayShare(session, "roadmap")}
      arrHidden={arrHidden}
      meId={user.id}
      nowMs={nowMs}
    />
  );
}
