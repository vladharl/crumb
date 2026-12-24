import type { SessionUser } from "@/lib/auth";
import { may } from "@/lib/permissions";
import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  db, items, agentProposals, conversations, conversationMessages, dedupeSuggestions, roadmapFollows, initiatives, productAreas,
  type Workspace,
} from "@crumb/db";
import { routeItem } from "@/lib/routing-db";
import { settleItem } from "@/lib/flow/run";
import { mergeItems } from "@/app/(app)/thread/[shortId]/actions";

// A teammate's yes or no on a reviewer proposal (lib/agent/heartbeat.ts).
// Yes does exactly the one change the proposal names, with the same checks
// as doing it by hand; no only records the answer, so the reviewer never
// proposes the same thing again. Admins and PMs only, in their own workspace.

export type DecideResult = { ok: true; status: "accepted" | "rejected" | "stale" } | { ok: false; error: string };

export async function decideProposal(ws: Workspace, user: SessionUser, id: string, yes: boolean): Promise<DecideResult> {
  if (!may(user, "requests.edit")) return { ok: false, error: "forbidden" };
  const [p] = await db.select().from(agentProposals)
    .where(and(eq(agentProposals.id, id), eq(agentProposals.workspaceId, ws.id))).limit(1);
  if (!p) return { ok: false, error: "not_found" };
  if (p.status !== "pending") return { ok: true, status: p.status as "accepted" | "rejected" | "stale" };

  const close = async (status: "accepted" | "rejected" | "stale") => {
    await db.update(agentProposals).set({ status, decidedAt: new Date(), decidedByWorkspaceUserId: user.id })
      .where(and(eq(agentProposals.id, p.id), eq(agentProposals.status, "pending")));
    return { ok: true as const, status };
  };

  if (!yes) {
    // A merge someone turned down here is also turned down on the request.
    if (p.kind === "merge" && p.itemId && p.targetItemId) {
      await db.update(dedupeSuggestions).set({ status: "dismissed", decidedAt: new Date() })
        .where(and(eq(dedupeSuggestions.itemId, p.itemId), eq(dedupeSuggestions.candidateItemId, p.targetItemId), eq(dedupeSuggestions.status, "pending")));
    }
    return close("rejected");
  }

  switch (p.kind) {
    case "place": {
      if (!p.itemId || !p.areaId) return close("stale");
      const [area] = await db.select({ id: productAreas.id }).from(productAreas)
        .where(and(eq(productAreas.id, p.areaId), eq(productAreas.workspaceId, ws.id))).limit(1);
      if (!area) return close("stale");
      const r = await db.update(items).set({ productAreaId: p.areaId, productAreaSource: "ai" })
        .where(and(eq(items.id, p.itemId), eq(items.workspaceId, ws.id), isNull(items.productAreaId))).returning({ id: items.id });
      if (!r.length) return close("stale");
      await settleItem(ws.id, p.itemId, { placed: await routeItem(ws.id, p.itemId) });
      return close("accepted");
    }
    case "merge": {
      if (!p.itemId || !p.targetItemId) return close("stale");
      const pair = await db.select({ id: items.id, shortId: items.shortId }).from(items)
        .where(and(eq(items.workspaceId, ws.id), isNull(items.mergedIntoId), inArray(items.id, [p.itemId, p.targetItemId])));
      const src = pair.find((r) => r.id === p.itemId);
      const dst = pair.find((r) => r.id === p.targetItemId);
      if (!src || !dst) return close("stale");
      // The thread's own merge: same checks, same customer email, same undo.
      const m = await mergeItems(src.shortId, dst.shortId);
      if (!m.ok) return { ok: false, error: m.error };
      return close("accepted");
    }
    case "vote": {
      if (!p.itemId || !p.initiativeId) return close("stale");
      const [entry] = await db.select({ id: initiatives.id }).from(initiatives)
        .where(and(eq(initiatives.id, p.initiativeId), eq(initiatives.workspaceId, ws.id))).limit(1);
      if (!entry) return close("stale");
      const r = await db.update(items).set({ initiativeId: p.initiativeId, updatedAt: new Date() })
        .where(and(eq(items.id, p.itemId), eq(items.workspaceId, ws.id), isNull(items.initiativeId), isNull(items.mergedIntoId)))
        .returning({ submitterId: items.submitterId });
      if (!r.length) return close("stale");
      // As if the assistant had matched it: the customer follows the entry.
      await db.insert(roadmapFollows).values({ workspaceId: ws.id, initiativeId: p.initiativeId, accountUserId: r[0]!.submitterId }).onConflictDoNothing();
      return close("accepted");
    }
    case "handoff": {
      if (!p.conversationId) return close("stale");
      const r = await db.update(conversations).set({ status: "human", handoffReason: p.detail ?? "asked", updatedAt: new Date() })
        .where(and(eq(conversations.id, p.conversationId), eq(conversations.workspaceId, ws.id)))
        .returning({ id: conversations.id });
      if (!r.length) return close("stale");
      await db.insert(conversationMessages).values({
        conversationId: p.conversationId, role: "system", workspaceUserId: user.id,
        body: `Handed to a person after review (${p.detail ?? "asked"}).`, meta: { reason: p.detail, by: "reviewer" },
      });
      return close("accepted");
    }
    default:
      return close("stale");
  }
}
