"use server";

import { revalidatePath } from "next/cache";
import { and, count, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db, savedViewPeople, savedViews, workspaceUsers } from "@crumb/db";
import type { Session } from "@/lib/auth";
import { getActiveSession } from "@/lib/server";
import { viewQuery } from "@/app/(app)/inbox/view-query";
import { mayShare, ownViews } from "./db";
import { roadmapQuery } from "./roadmap";
import { PATH, type Audience, type Canon, type Page, type SavedView } from "./url";

const CANON: Record<Page, Canon> = { roadmap: roadmapQuery, inbox: viewQuery };
const NAME_MAX = 60;
const VIEWS_MAX = 50;
const QUERY_MAX = 12_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const no = (error: string) => ({ ok: false as const, error });

const isPage = (p: unknown): p is Page => p === "roadmap" || p === "inbox";
const isAudience = (a: unknown): a is Audience => a === "everyone" || a === "some" || a === "me";
/** The page's query as it is stored. */
const clean = (page: Page, q: unknown) => (typeof q === "string" && q.length <= QUERY_MAX ? CANON[page](q) : "");

/** The picked people who are active teammates, without the person sharing. */
async function teammates(s: Session, audience: Audience, ids: unknown): Promise<string[]> {
  const list = audience === "some" && Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string" && UUID.test(x)).slice(0, 500) : [];
  if (!list.length) return [];
  const rows = await db.select({ id: workspaceUsers.id }).from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, s.workspace.id), inArray(workspaceUsers.id, list), ne(workspaceUsers.id, s.user.id), isNull(workspaceUsers.deactivatedAt)));
  return rows.map(r => r.id);
}

async function mine(s: Session, id: unknown) {
  if (typeof id !== "string" || !UUID.test(id)) return null;
  const [v] = await db.select().from(savedViews).where(and(eq(savedViews.id, id), ownViews(s))).limit(1);
  return v ? { ...v, page: v.page as Page, audience: v.audience as Audience } : null;
}

export async function createView(page: Page, name: string, query: string, audience: Audience, people: string[]): Promise<Result<{ view: SavedView }>> {
  const s = await getActiveSession();
  if (!isPage(page) || !isAudience(audience)) return no("bad_value");
  const label = typeof name === "string" ? name.trim() : "";
  if (!label) return no("name_required");
  if (label.length > NAME_MAX) return no("name_too_long");
  const q = clean(page, query);
  if (!q) return no("Change the view first, then save it.");
  if (audience !== "me" && !mayShare(s, page)) return no("forbidden");
  const own = and(eq(savedViews.workspaceUserId, s.user.id), eq(savedViews.page, page));
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(savedViews).where(own);
  if (n >= VIEWS_MAX) return no(`You can keep up to ${VIEWS_MAX} views. Delete one first.`);

  const ids = await teammates(s, audience, people);
  const view = await db.transaction(async tx => {
    const [v] = await tx.insert(savedViews)
      .values({ workspaceId: s.workspace.id, workspaceUserId: s.user.id, page, name: label, query: q, audience })
      .onConflictDoNothing({ target: [savedViews.workspaceUserId, savedViews.page, savedViews.name] })
      .returning({ id: savedViews.id });
    if (v && ids.length) await tx.insert(savedViewPeople).values(ids.map(id => ({ viewId: v.id, workspaceUserId: id })));
    return v;
  });
  if (!view) return no("You already have a view with that name.");
  revalidatePath(PATH[page]);
  return { ok: true, view: { id: view.id, name: label, query: q, audience, people: ids, mine: true } };
}

/** Saves the page as it is now into the view, for everyone who has it. */
export async function updateView(id: string, query: string): Promise<Result<{ query: string }>> {
  const s = await getActiveSession();
  const v = await mine(s, id);
  if (!v) return no("not_found");
  if (v.audience !== "me" && !mayShare(s, v.page)) return no("forbidden");
  const q = clean(v.page, query);
  await db.update(savedViews).set({ query: q, updatedAt: sql`now()` }).where(eq(savedViews.id, v.id));
  revalidatePath(PATH[v.page]);
  return { ok: true, query: q };
}

export async function shareView(id: string, audience: Audience, people: string[]): Promise<Result<{ people: string[] }>> {
  const s = await getActiveSession();
  if (!isAudience(audience)) return no("bad_value");
  const v = await mine(s, id);
  if (!v) return no("not_found");
  // Without edit access a view can still be taken back.
  if (audience !== "me" && !mayShare(s, v.page)) return no("forbidden");
  const ids = await teammates(s, audience, people);
  await db.transaction(async tx => {
    // Taking over a view whose maker has left, so "Just me" has someone.
    await tx.update(savedViews).set({ audience, workspaceUserId: v.workspaceUserId ?? s.user.id, updatedAt: sql`now()` }).where(eq(savedViews.id, v.id));
    await tx.delete(savedViewPeople).where(eq(savedViewPeople.viewId, v.id));
    if (ids.length) await tx.insert(savedViewPeople).values(ids.map(x => ({ viewId: v.id, workspaceUserId: x })));
  });
  revalidatePath(PATH[v.page]);
  return { ok: true, people: ids };
}

export async function deleteView(id: string): Promise<Result> {
  const s = await getActiveSession();
  const v = await mine(s, id);
  if (!v) return no("not_found");
  await db.delete(savedViews).where(eq(savedViews.id, v.id));
  revalidatePath(PATH[v.page]);
  return { ok: true };
}
