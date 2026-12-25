import { accounts, db, productAreas, workspaceUsers } from "@crumb/db";
import { and, asc, eq, inArray } from "drizzle-orm";
import { getActiveSession } from "@/lib/server";
import { getPerms } from "@/lib/permissions-server";
import { can, may } from "@/lib/permissions";
import { maskArrDeep } from "@/lib/arr-mask";
import { filterable } from "@/lib/account-filters";
import { listFields } from "@/lib/custom-fields-db";
import { loadViews, mayShare, shareWith } from "@/lib/views/db";
import { valuesOf, type RoadmapLists } from "@/lib/views/roadmap";
import { loadBoardRows } from "./load";
import { InitiativesBoard, type BoardItem } from "./InitiativesBoard";

export async function InitiativesBoardTile() {
  const session = await getActiveSession();
  const { workspace, user } = session;

  const [rows, areas, team, everyone, accountFields, views, perms] = await Promise.all([
    loadBoardRows(workspace.id),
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
