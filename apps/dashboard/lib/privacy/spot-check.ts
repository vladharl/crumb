import "server-only";
import type { Perms } from "@/lib/permissions";
import { and, asc, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { db, items, replies, phiSpotChecks, workspaces } from "@crumb/db";
import { auditAs } from "@/lib/audit-server";
import { isPhiReviewer, phiOn } from "./phi-gate";
import { reportPhi } from "./vault";

// PHI spot checks (Settings > Privacy and AI > PHI reports and vault, Show:
// Spot checks). A reviewer reads a random sample of stored requests, as every
// teammate sees them, and marks each one "No PHI" or "Missed PHI". A miss files
// a report, which quarantines the request at once. The share of clean requests
// is the number a buyer asks for ("99% of a quarterly sample of 1,000").

export const SPOT_SIZES = [100, 500, 1000] as const;
const WINDOW_DAYS = 90;

type Actor = { id: string; name: string; email?: string | null; role: string; perms: Perms };
type Fail = { ok: false; error: string };

async function reviewerWs(workspaceId: string, user: Actor) {
  const [ws] = await db.select({
    id: workspaces.id, enterprise: workspaces.enterprise, redactKinds: workspaces.redactKinds,
  }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!ws || !phiOn(ws)) return { ok: false, error: "Health information protection is off for this workspace." } as Fail;
  if (!isPhiReviewer(user)) return { ok: false, error: "Only PHI reviewers run spot checks." } as Fail;
  return { ok: true as const, ws };
}

export type SpotSummary = { id: string; at: string; by: string | null; size: number; checked: number; missed: number; finished: boolean };

export function summarize(row: { itemIds: string[]; marks: Record<string, string> }): { size: number; checked: number; missed: number } {
  const marks = Object.values(row.marks ?? {});
  return { size: row.itemIds.length, checked: marks.length, missed: marks.filter(m => m === "missed").length };
}

/** Start a spot check on a random sample of requests from the last 90 days. */
export async function startSpotCheck(workspaceId: string, user: Actor, size: number): Promise<{ ok: true; id: string } | Fail> {
  const g = await reviewerWs(workspaceId, user);
  if (!g.ok) return g;
  if (!(SPOT_SIZES as readonly number[]).includes(size)) return { ok: false, error: "Pick 100, 500 or 1,000." };
  const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000);
  const sample = await db.select({ id: items.id }).from(items)
    .where(and(eq(items.workspaceId, workspaceId), isNull(items.quarantinedAt), gte(items.createdAt, since)))
    .orderBy(sql`random()`).limit(size);
  if (!sample.length) return { ok: false, error: "No requests from the last 90 days to check." };
  const [row] = await db.insert(phiSpotChecks).values({ workspaceId, startedById: user.id, itemIds: sample.map(s => s.id) })
    .returning({ id: phiSpotChecks.id });
  await auditAs(workspaceId, user, { action: "phi.spot_check_started", target: { type: "phi_spot_check", id: row!.id }, meta: { size: sample.length } });
  return { ok: true, id: row!.id };
}

export type SpotItem = { id: string; shortId: string; title: string; body: string; replies: string[] };
export type SpotState = {
  id: string; size: number; checked: number; missed: number; finished: boolean;
  next: SpotItem | null;
};

/** Where a spot check stands, with the next unmarked request (as stored). */
export async function loadSpotCheck(workspaceId: string, user: Actor, id: string): Promise<{ ok: true; state: SpotState } | Fail> {
  const g = await reviewerWs(workspaceId, user);
  if (!g.ok) return g;
  const [row] = await db.select().from(phiSpotChecks)
    .where(and(eq(phiSpotChecks.id, id), eq(phiSpotChecks.workspaceId, workspaceId))).limit(1);
  if (!row) return { ok: false, error: "Spot check not found." };
  const s = summarize(row);
  const left = row.itemIds.filter(i => !(i in (row.marks ?? {})));
  let next: SpotItem | null = null;
  if (!row.finishedAt && left.length) {
    // An item deleted since the sample was drawn is skipped (marked clean is
    // wrong, so it simply drops out of the remaining list).
    const [it] = await db.select({ id: items.id, shortId: items.shortId, title: items.title, body: items.body, q: items.quarantinedAt })
      .from(items).where(and(eq(items.workspaceId, workspaceId), inArray(items.id, left))).limit(1);
    if (it) {
      const reps = await db.select({ body: replies.body }).from(replies).where(eq(replies.itemId, it.id)).orderBy(asc(replies.createdAt)).limit(20);
      next = { id: it.id, shortId: it.shortId, title: it.title, body: it.body, replies: reps.map(r => r.body) };
    }
  }
  return { ok: true, state: { id: row.id, ...s, finished: !!row.finishedAt, next } };
}

/** Mark one request. "missed" also files a report, which quarantines it. */
export async function markSpotItem(workspaceId: string, user: Actor, id: string, itemId: string, mark: "clean" | "missed", note: string): Promise<{ ok: true } | Fail> {
  const g = await reviewerWs(workspaceId, user);
  if (!g.ok) return g;
  const [row] = await db.select().from(phiSpotChecks)
    .where(and(eq(phiSpotChecks.id, id), eq(phiSpotChecks.workspaceId, workspaceId))).limit(1);
  if (!row || row.finishedAt) return { ok: false, error: "This spot check is closed." };
  if (!row.itemIds.includes(itemId)) return { ok: false, error: "That request is not in this sample." };
  if (mark === "missed") {
    const r = await reportPhi(workspaceId, user, itemId, `Spot check: ${note.trim() || "missed PHI"}`);
    if (!r.ok) return r;
  }
  const [after] = await db.update(phiSpotChecks)
    .set({ marks: sql`${phiSpotChecks.marks} || ${JSON.stringify({ [itemId]: mark })}::jsonb` })
    .where(eq(phiSpotChecks.id, id))
    .returning();
  // The last request marked closes the check and logs its result.
  if (after && after.itemIds.every(i => i in (after.marks ?? {}))) await finishSpotCheck(workspaceId, user, id);
  return { ok: true };
}

/** Close a spot check (all marked, or stopped early) and log its result. */
export async function finishSpotCheck(workspaceId: string, user: Actor, id: string): Promise<{ ok: true } | Fail> {
  const g = await reviewerWs(workspaceId, user);
  if (!g.ok) return g;
  const [row] = await db.update(phiSpotChecks).set({ finishedAt: new Date() })
    .where(and(eq(phiSpotChecks.id, id), eq(phiSpotChecks.workspaceId, workspaceId), isNull(phiSpotChecks.finishedAt)))
    .returning();
  if (!row) return { ok: false, error: "This spot check is already closed." };
  const s = summarize(row);
  await auditAs(workspaceId, user, { action: "phi.spot_check_finished", target: { type: "phi_spot_check", id }, meta: s });
  return { ok: true };
}

/** The workspace's spot checks, newest first, for the Settings card. */
export async function listSpotChecks(workspaceId: string, names: Map<string, string>): Promise<SpotSummary[]> {
  const rows = await db.select().from(phiSpotChecks).where(eq(phiSpotChecks.workspaceId, workspaceId))
    .orderBy(desc(phiSpotChecks.createdAt)).limit(20);
  return rows.map(r => ({
    id: r.id, at: r.createdAt.toISOString(), by: r.startedById ? names.get(r.startedById) ?? null : null,
    ...summarize(r), finished: !!r.finishedAt,
  }));
}
