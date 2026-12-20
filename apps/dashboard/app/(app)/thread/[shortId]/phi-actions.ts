"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db, items } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { isDemo } from "@/lib/demo";
import { openOriginal, reportPhi, resolvePhi, type Original } from "@/lib/privacy/vault";

type Result<T = undefined> = { ok: true; value?: T } | { ok: false; error: string };

// Anyone on the team may report; reviewers resolve and open originals
// (lib/privacy/vault checks who is a reviewer).
export async function reportPhiAction(shortId: string, note: string): Promise<Result> {
  const s = await requireSession();
  if (isDemo(s.workspace)) return { ok: false, error: "The demo is read-only." };
  const [item] = await db.select({ id: items.id }).from(items)
    .where(and(eq(items.workspaceId, s.workspace.id), eq(items.shortId, shortId))).limit(1);
  if (!item) return { ok: false, error: "Request not found." };
  const r = await reportPhi(s.workspace.id, s.user, item.id, note);
  if (!r.ok) return r;
  revalidatePath(`/thread/${shortId}`);
  return { ok: true };
}

export async function resolvePhiAction(shortId: string, incidentId: string, outcome: "release" | "confirm", terms: string[], note: string): Promise<Result<number>> {
  const s = await requireSession();
  const r = await resolvePhi(s.workspace.id, s.user, incidentId, { outcome, terms, note });
  if (!r.ok) return r;
  revalidatePath(`/thread/${shortId}`);
  return { ok: true, value: r.removed };
}

export async function openOriginalAction(vaultId: string, reason: string): Promise<Result<Original>> {
  const s = await requireSession();
  const r = await openOriginal(s.workspace.id, s.user, vaultId, reason);
  return r.ok ? { ok: true, value: r.original } : r;
}
