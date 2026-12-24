"use server";

import { and, eq, inArray, or } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { db, insightViews, items, workspaces } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { can, may } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";
import { originFromHeaders } from "@/lib/origin";
import { tellList, tellPeople, type VendorRole } from "@/lib/items/mutations";
import { parseScope, scopeQuery } from "@/lib/insights/scope";
import { loadUntold } from "@/lib/insights/data";
import { createInitiative, bulkSetInitiative } from "../initiatives/actions";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const canManage = (user: Parameters<typeof may>[0]) => may(user, "requests.edit");

/** Email everyone who asked for this and hasn't heard, as Tell customers does. */
async function tellWaiting(actor: Parameters<typeof tellPeople>[0], shortId: string, origin: string | null): Promise<Result<{ emailed: number; reason?: string }>> {
  const waiting = (await tellList(actor.workspaceId, shortId))?.people.filter(p => !p.told) ?? [];
  if (!waiting.length) return { ok: true, emailed: 0, reason: "already_told" };
  const email = waiting.filter(p => p.how === "email").map(p => p.submitterId);
  if (!email.length) return { ok: true, emailed: 0, reason: waiting[0]!.reason ?? "no_email" };
  const r = await tellPeople(actor, { itemShortId: shortId, email, byHand: [], origin });
  return r.ok ? { ok: true, emailed: r.emailed, reason: r.emailed ? undefined : "not_delivered" } : r;
}

export async function notifyUntoldOne(shortId: string): Promise<Result<{ emailed: number; reason?: string }>> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };
  const r = await tellWaiting(
    { workspaceId: workspace.id, actorWorkspaceUserId: user.id, role: user.role, perms: user.perms },
    shortId, originFromHeaders(await headers()),
  );
  if (r.ok) revalidatePath("/insights");
  return r;
}

/** Email every customer in the current scope who never heard their request shipped. */
export async function notifyUntoldAll(query: string): Promise<Result<{ emailed: number; skipped: number }>> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };
  const s = parseScope(Object.fromEntries(new URLSearchParams(query)));
  // As on the page: a role that can't see ARR can't narrow by tier, an ARR band.
  const hideArr = !can(await permsFor(user), "arr.view");
  if (hideArr) s.tier = null;
  const { rows } = await loadUntold({ ws: workspace.id, s, me: user.id, now: new Date(), hideArr }, 200);
  const actor = { workspaceId: workspace.id, actorWorkspaceUserId: user.id, role: user.role, perms: user.perms };
  const origin = originFromHeaders(await headers());
  let emailed = 0, skipped = 0;
  for (const r of rows) {
    const x = await tellWaiting(actor, r.shortId, origin);
    if (x.ok && x.emailed) emailed += x.emailed; else skipped++;
  }
  revalidatePath("/insights");
  return { ok: true, emailed, skipped };
}

/** Save the current view under a name, for its owner or the whole team. */
export async function saveInsightView(input: { name: string; query: string; shared: boolean }): Promise<Result<{ id: string }>> {
  const { workspace, user } = await getActiveSession();
  const name = input.name.trim().slice(0, 80);
  if (!name) return { ok: false, error: "name_required" };
  // Store the canonical form, so the same view never saves twice under two spellings.
  const query = scopeQuery(parseScope(Object.fromEntries(new URLSearchParams(input.query))));
  const shared = input.shared && canManage(user);
  const [row] = await db.insert(insightViews)
    .values({ workspaceId: workspace.id, workspaceUserId: user.id, name, query, shared })
    .returning({ id: insightViews.id });
  revalidatePath("/insights");
  return { ok: true, id: row.id };
}

export async function deleteInsightView(id: string): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  // Your own view, or a shared one if you are an admin.
  await db.delete(insightViews).where(and(
    eq(insightViews.id, id), eq(insightViews.workspaceId, workspace.id),
    may(user, "settings.manage") ? or(eq(insightViews.workspaceUserId, user.id), eq(insightViews.shared, true)) : eq(insightViews.workspaceUserId, user.id),
  ));
  revalidatePath("/insights");
  return { ok: true };
}

/** The team's first-reply target, in hours. */
export async function setReplyTarget(hours: number): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };
  if (![1, 4, 8, 24, 48, 72].includes(hours)) return { ok: false, error: "bad_target" };
  await db.update(workspaces).set({ firstReplyTargetHours: hours }).where(eq(workspaces.id, workspace.id));
  revalidatePath("/insights");
  return { ok: true };
}

/** Turn an emerging topic into an initiative holding its requests. */
export async function makeInitiativeFromTopic(input: { name: string; shortIds: string[] }): Promise<Result<{ id: string; shortId: string }>> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };
  const ids = await db.select({ id: items.id }).from(items)
    .where(and(eq(items.workspaceId, workspace.id), inArray(items.shortId, input.shortIds.slice(0, 100))));
  const made = await createInitiative({ name: input.name.slice(0, 80) });
  if (!made.ok) return made;
  if (ids.length) {
    const r = await bulkSetInitiative(ids.map(x => x.id), made.id);
    if (!r.ok) return r;
  }
  revalidatePath("/insights");
  return { ok: true, id: made.id, shortId: made.shortId };
}
