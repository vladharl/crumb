"use server";

import { may } from "@/lib/permissions";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, items, signals } from "@crumb/db";
import { getActiveSession } from "@/lib/server";

type Result = { ok: true; count: number } | { ok: false; error: string };

const canSort = (user: Parameters<typeof may>[0]) => may(user, "requests.edit");
const MAX = 500;

// The signals an action touches: the ids given, or every unsorted signal in a
// "Not sorted yet" group (same key as loadUnsorted).
function target(ws: string, pick: { ids?: string[]; group?: string }) {
  const base = and(eq(signals.workspaceId, ws), isNull(signals.itemId), ne(signals.kind, "crumb"));
  if (pick.ids?.length) return and(base, inArray(signals.id, pick.ids.slice(0, MAX)));
  if (pick.group != null) {
    const key = sql`coalesce(${signals.platform}, '') || '|' || coalesce(${signals.appVersion}, '') || '|' || case when ${signals.appVersion} is null then ${signals.kind} else '' end`;
    return and(base, isNull(signals.sortedAt), isNull(signals.evidenceItemId), sql`${key} = ${pick.group}`);
  }
  return null;
}

function done() {
  revalidatePath("/inbox");
  revalidatePath("/thread/[shortId]", "page");
}

/** Add reviews or posts to a request as its evidence. */
export async function addEvidence(pick: { ids?: string[]; group?: string }, shortId: string): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (!canSort(user)) return { ok: false, error: "forbidden" };
  const [item] = await db.select({ id: items.id }).from(items)
    .where(and(eq(items.workspaceId, workspace.id), eq(items.shortId, shortId))).limit(1);
  if (!item) return { ok: false, error: "not_found" };
  const where = target(workspace.id, pick);
  if (!where) return { ok: false, error: "nothing_picked" };
  const rows = await db.update(signals).set({ evidenceItemId: item.id, sortedAt: new Date() }).where(where).returning({ id: signals.id });
  done();
  return { ok: true, count: rows.length };
}

/** Dismiss: it leaves "Not sorted yet" and stays in All feedback. */
export async function dismissEvidence(pick: { ids?: string[]; group?: string }): Promise<Result & { ids?: string[] }> {
  const { workspace, user } = await getActiveSession();
  if (!canSort(user)) return { ok: false, error: "forbidden" };
  const where = target(workspace.id, pick);
  if (!where) return { ok: false, error: "nothing_picked" };
  const rows = await db.update(signals).set({ sortedAt: new Date() }).where(and(where, isNull(signals.evidenceItemId))).returning({ id: signals.id });
  done();
  return { ok: true, count: rows.length, ids: rows.map((r) => r.id) };
}

/** Undo a dismiss or take a review off a request: back to "Not sorted yet". */
export async function unsortEvidence(ids: string[]): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (!canSort(user)) return { ok: false, error: "forbidden" };
  const where = target(workspace.id, { ids });
  if (!where) return { ok: false, error: "nothing_picked" };
  const rows = await db.update(signals).set({ sortedAt: null, evidenceItemId: null }).where(where).returning({ id: signals.id });
  done();
  return { ok: true, count: rows.length };
}
