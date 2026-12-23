import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, items, initiatives, agentProposals } from "@crumb/db";
import type { NeedsItem } from "@/lib/needs-you";

// Pending reviewer proposals as Needs you rows. The title asks the question,
// the sub line says why (written by code in lib/agent/checks.ts), and the row
// opens the request so the teammate can look before answering.

const target = alias(items, "target");

export async function loadProposals(workspaceId: string, limit: number): Promise<NeedsItem[]> {
  const rows = await db.select({
    id: agentProposals.id, kind: agentProposals.kind, reason: agentProposals.reason, at: agentProposals.createdAt,
    shortId: items.shortId, title: items.title, targetShortId: target.shortId, entry: initiatives.name,
  })
    .from(agentProposals)
    .leftJoin(items, and(eq(items.id, agentProposals.itemId), eq(items.workspaceId, workspaceId)))
    .leftJoin(target, and(eq(target.id, agentProposals.targetItemId), eq(target.workspaceId, workspaceId)))
    .leftJoin(initiatives, and(eq(initiatives.id, agentProposals.initiativeId), eq(initiatives.workspaceId, workspaceId)))
    .where(and(eq(agentProposals.workspaceId, workspaceId), eq(agentProposals.status, "pending")))
    .orderBy(desc(agentProposals.createdAt))
    .limit(limit);

  const out: NeedsItem[] = [];
  for (const r of rows) {
    if (!r.shortId) continue;
    const title =
      r.kind === "place" ? `Put ${r.shortId} on the map?`
      : r.kind === "merge" && r.targetShortId ? `Merge ${r.shortId} into ${r.targetShortId}?`
      : r.kind === "vote" && r.entry ? `Add ${r.shortId} to “${r.entry}”?`
      : r.kind === "handoff" ? `Hand ${r.shortId}’s chat to a person?`
      : null;
    if (!title) continue;
    out.push({
      key: `agent:${r.id}`,
      kind: "agent", section: "inbox",
      title,
      sub: `${r.title} · ${r.reason}`,
      note: r.reason,
      href: `/thread/${r.shortId}`,
      action: "Open",
      at: new Date(r.at).toISOString(),
      proposal: { id: r.id },
    });
  }
  return out;
}
