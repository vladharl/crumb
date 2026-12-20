import "server-only";
import { and, asc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, items, itemTickets, workspaces } from "@crumb/db";
import { emitEvent } from "./webhooks";
import { LOOP_CLOSED_STATUSES } from "./loop";
import { notifyEngDone } from "./vendor-notify";
import { rollup, rowDone, type Rollup } from "./item-tickets-rollup";

// Item ↔ tracker ticket links (item_tickets) and the rolled-up cache on
// items.external_*. Every write to either goes through here, so the cache is
// always the rollup of the rows (lib/item-tickets-rollup.ts says how).

export type TicketInput = {
  provider: string;
  key: string;
  uid: string | null;
  url: string | null;
  status: string | null;
  statusCategory?: string | null;
  project?: string | null;
  release?: string | null;
};

const httpsOrNull = (url: string | null | undefined) =>
  url && URL.canParse(url) && new URL(url).protocol === "https:" ? url : null;

// Recompute items.external_* for `itemIds` from their rows. Returns each
// item's cache before and after, for the callers that emit events.
export type RollupChange = { before: Rollup; after: Rollup; allDone: boolean; count: number };

export async function recomputeRollups(itemIds: string[]): Promise<Map<string, RollupChange>> {
  const out = new Map<string, RollupChange>();
  if (itemIds.length === 0) return out;
  const ids = [...new Set(itemIds)];
  const [rows, current] = await Promise.all([
    db.select().from(itemTickets).where(inArray(itemTickets.itemId, ids)).orderBy(asc(itemTickets.createdAt)),
    db.select({
      id: items.id,
      externalProvider: items.externalProvider,
      externalTicketId: items.externalTicketId,
      externalTicketUid: items.externalTicketUid,
      externalTicketUrl: items.externalTicketUrl,
      externalStatus: items.externalStatus,
      externalSyncedAt: items.externalSyncedAt,
    }).from(items).where(inArray(items.id, ids)),
  ]);
  for (const cur of current) {
    const mine = rows.filter(r => r.itemId === cur.id);
    const after = rollup(mine);
    const { id, ...before } = cur;
    out.set(id, { before, after, allDone: mine.length > 0 && mine.every(rowDone), count: mine.length });
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    await db.update(items).set({ ...after, updatedAt: new Date() }).where(eq(items.id, id));
  }
  return out;
}

export async function listTickets(itemId: string) {
  return db.select().from(itemTickets).where(eq(itemTickets.itemId, itemId)).orderBy(asc(itemTickets.createdAt));
}

// Link one ticket to one item. False when that ticket is already linked to it
// (a double click, or two tabs).
export async function linkTicket(workspaceId: string, itemId: string, t: TicketInput): Promise<boolean> {
  const inserted = await db.insert(itemTickets).values({
    workspaceId,
    itemId,
    provider: t.provider,
    ticketKey: t.key,
    ticketUid: t.uid,
    url: httpsOrNull(t.url),
    status: t.status,
    statusCategory: t.statusCategory ?? null,
    project: t.project ?? null,
    release: t.release ?? null,
  }).onConflictDoNothing().returning({ id: itemTickets.id });
  if (inserted.length === 0) return false;
  await recomputeRollups([itemId]);
  return true;
}

// Remove one link (by row id, scoped to the item). Returns the removed row.
export async function unlinkTicket(itemId: string, linkId: string) {
  const [gone] = await db.delete(itemTickets)
    .where(and(eq(itemTickets.id, linkId), eq(itemTickets.itemId, itemId)))
    .returning();
  if (gone) await recomputeRollups([itemId]);
  return gone ?? null;
}

// ─── tracker status sync ─────────────────────────────────────
// The links a tracker event is about: those holding the ticket's stable id,
// plus rows linked before ids were stored (no uid yet) that match `legacy`,
// the route's old key (or URL) match. A key never matches a row that has an
// id, so a key that moved on can't pull in the wrong item.
export function byTicket(uid: string | null | undefined, legacy: SQL): SQL {
  return uid
    ? or(eq(itemTickets.ticketUid, uid), and(isNull(itemTickets.ticketUid), legacy))!
    : legacy;
}

// The Linear/Jira/GitHub status webhooks: update the item_tickets rows `where`
// matches (the route's tenant scoping), roll each item up again, and emit
// item.external_status_changed for each item whose rolled-up status moved.
// When an open loop's tickets are now all done, the team hears it
// (notifyEngDone): engineering finished, so someone should tell the customer.
// `ticket` is the ticket as the tracker describes it now: its uid fills in
// rows linked before ids were stored, and its key and URL replace the stored
// ones, which a move or rename changes (an https URL only).
// ponytail: read-then-update, so two near-simultaneous deliveries for one
// ticket can report a stale from_status. Fine for a notification.
export async function syncExternalStatus(
  where: SQL | undefined,
  toStatus: string | null,
  ticket?: {
    uid?: string | null; key: string; url?: string | null;
    statusCategory?: string | null; project?: string | null; release?: string | null;
  },
): Promise<string[]> {
  const linked = await db
    .select({ id: itemTickets.id, itemId: itemTickets.itemId })
    .from(itemTickets)
    .where(where);
  if (linked.length === 0) return [];

  const url = httpsOrNull(ticket?.url);
  await db
    .update(itemTickets)
    .set({
      status: toStatus,
      // When the tracker's status last moved, not when it last wrote: Linear
      // and GitHub send every label or description edit too, and "Eng done,
      // not told" (engDoneUntold) reads this as when it went done.
      syncedAt: sql`CASE WHEN ${itemTickets.status} IS DISTINCT FROM ${toStatus}::text THEN now() ELSE ${itemTickets.syncedAt} END`,
      ...(ticket ? { ticketKey: ticket.key } : {}),
      ...(ticket?.uid ? { ticketUid: ticket.uid } : {}),
      ...(url ? { url } : {}),
      ...(ticket?.statusCategory !== undefined ? { statusCategory: ticket.statusCategory } : {}),
      ...(ticket?.project !== undefined ? { project: ticket.project } : {}),
      ...(ticket?.release !== undefined ? { release: ticket.release } : {}),
    })
    .where(inArray(itemTickets.id, linked.map(l => l.id)));

  const itemIds = [...new Set(linked.map(l => l.itemId))];
  const changes = await recomputeRollups(itemIds);
  const info = await db
    .select({
      id: items.id, status: items.status, workspaceId: items.workspaceId, slug: workspaces.slug,
      shortId: items.shortId, title: items.title, type: items.type,
    })
    .from(items)
    .innerJoin(workspaces, eq(workspaces.id, items.workspaceId))
    .where(inArray(items.id, itemIds));

  const at = new Date().toISOString();
  const engDone: string[] = [];
  for (const r of info) {
    const c = changes.get(r.id);
    if (!c || c.before.externalStatus === c.after.externalStatus) continue;
    void emitEvent(r.workspaceId, {
      type: "item.external_status_changed",
      workspace: r.slug,
      item: { short_id: r.shortId, title: r.title, type: r.type },
      ticket: { provider: c.after.externalProvider ?? "", id: c.after.externalTicketId ?? ticket?.key ?? "", url: c.after.externalTicketUrl },
      from_status: c.before.externalStatus,
      to_status: c.after.externalStatus,
      at,
    });
    // Every ticket now done, not moving between done states (Resolved to Closed).
    const wasDone = !!c.before.externalProvider && rowDone({ provider: c.before.externalProvider, status: c.before.externalStatus, statusCategory: null });
    if (c.allDone && !wasDone && !LOOP_CLOSED_STATUSES.has(r.status)) engDone.push(r.id);
  }
  if (engDone.length) void notifyEngDone({ itemIds: engDone });
  return itemIds;
}
