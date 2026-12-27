"use server";

import { may } from "@/lib/permissions";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, inboundCaptures } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { composeItem } from "@/lib/compose";
import { isPulledConnectorSource } from "@/lib/feedback/source";
import { oneAtATime } from "@/lib/one-at-a-time";
import { linkCaptureSource } from "@/lib/capture-links";

const canManage = (user: Parameters<typeof may>[0]) => may(user, "requests.edit");

export type CaptureActionResult = { ok: true; shortId?: string } | { ok: false; error: string };

// Confirm a pending capture's account mapping and create the real item via the
// shared composeItem (upserts account+submitter, satisfies the NOT-NULL FK),
// then mark the capture accepted.
export type CaptureInput = {
  captureId: string;
  accountName: string;
  // Blank when the capture has no sender address and nobody typed one.
  submitterEmail?: string;
  submitterName?: string;
  type: string;
  title: string;
  body?: string;
};

export async function createItemFromCapture(input: CaptureInput): Promise<CaptureActionResult> {
  // Two clicks, or a click and a dismiss, at once: the second sees what the
  // first decided instead of making a second request.
  return oneAtATime(`capture:${input.captureId}`, () => accept(input));
}

async function accept(input: CaptureInput): Promise<CaptureActionResult> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };

  const [cap] = await db
    .select({ id: inboundCaptures.id, status: inboundCaptures.status, source: inboundCaptures.source, rawMeta: inboundCaptures.rawMeta, externalId: inboundCaptures.externalId, relevance: inboundCaptures.relevanceScore, confidence: inboundCaptures.suggestedConfidence })
    .from(inboundCaptures)
    .where(and(eq(inboundCaptures.workspaceId, workspace.id), eq(inboundCaptures.id, input.captureId)))
    .limit(1);
  if (!cap) return { ok: false, error: "not_found" };
  if (cap.status !== "pending") return { ok: false, error: "already_decided" };

  // Carry the capture's origin onto the item so provenance (and the
  // widget-only auto-notify rule, lib/feedback/source) survive acceptance —
  // accepting a Zendesk/Gong capture must not turn it into a notifiable item.
  let sourceUrl: string | null = null;
  try {
    sourceUrl = cap.rawMeta ? ((JSON.parse(cap.rawMeta) as { url?: string | null }).url ?? null) : null;
  } catch {
    sourceUrl = null;
  }

  // No sender address (a Gong call, a Freshdesk ticket, a forward that carried
  // only a name) still makes a request: filed under a reserved .invalid
  // placeholder, one per capture, as Slack does. Nobody is emailed at it
  // (lib/email, customerNotifyPlan) and Mark as spam never blocks it.
  const typedEmail = input.submitterEmail?.trim() ?? "";
  const r = await composeItem({
    workspaceId: workspace.id,
    workspace,
    actorWorkspaceUserId: user.id,
    accountName: input.accountName,
    submitterEmail: typedEmail || `${cap.source}-${cap.id}@capture.invalid`,
    submitterName: input.submitterName?.trim() || (typedEmail ? undefined : "Unknown sender"),
    type: input.type,
    title: input.title,
    body: input.body,
    source: cap.source,
    sourceUrl,
    captureId: cap.id,
    // One request, one AI action: Autopilot scores what it read, and other
    // captures were matched to a customer when they came in.
    counted: (isPulledConnectorSource(cap.source) ? cap.relevance : cap.confidence) != null,
  });
  if (!r.ok) return { ok: false, error: r.error };

  await db
    .update(inboundCaptures)
    .set({ status: "accepted", createdItemId: r.itemId, decidedAt: new Date(), decidedByWorkspaceUserId: user.id })
    .where(eq(inboundCaptures.id, cap.id));

  // A GitHub issue or discussion links to the request it became, so its status
  // can be written back and a closed issue shows on the request.
  // A ServiceNow case gets a work note now and on each status change.
  await linkCaptureSource(workspace.id, cap.source, r.itemId, cap.externalId, cap.rawMeta);

  revalidatePath("/inbox");
  return { ok: true, shortId: r.shortId };
}

export async function dismissCapture(captureId: string): Promise<CaptureActionResult> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };

  // Only one still waiting: Undo on a message that already became a request
  // would put it back in the queue and let it become a second one.
  const [dismissed] = await oneAtATime(`capture:${captureId}`, () => db
    .update(inboundCaptures)
    .set({ status: "dismissed", decidedAt: new Date(), decidedByWorkspaceUserId: user.id })
    .where(and(eq(inboundCaptures.workspaceId, workspace.id), eq(inboundCaptures.id, captureId), eq(inboundCaptures.status, "pending")))
    .returning({ id: inboundCaptures.id }));
  if (!dismissed) return { ok: false, error: "already_decided" };

  revalidatePath("/inbox");
  return { ok: true };
}

// Undo a dismiss: dismissal is a soft status flip, so restoring is just moving
// it back to "pending" (only if it's still dismissed — never resurrect a
// capture that was meanwhile accepted into a real item).
export async function restoreCapture(captureId: string): Promise<CaptureActionResult> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };

  const [cap] = await db
    .select({ status: inboundCaptures.status })
    .from(inboundCaptures)
    .where(and(eq(inboundCaptures.workspaceId, workspace.id), eq(inboundCaptures.id, captureId)))
    .limit(1);
  if (!cap) return { ok: false, error: "not_found" };
  if (cap.status !== "dismissed") return { ok: false, error: "already_decided" };

  await db
    .update(inboundCaptures)
    .set({ status: "pending", decidedAt: null, decidedByWorkspaceUserId: null })
    .where(and(eq(inboundCaptures.workspaceId, workspace.id), eq(inboundCaptures.id, captureId)));

  revalidatePath("/inbox");
  return { ok: true };
}
