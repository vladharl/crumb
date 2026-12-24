"use server";

import { may } from "@/lib/permissions";
import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, accounts, roadmapViews } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { auditAs } from "@/lib/audit-server";
import { newToken } from "@/lib/roadmap-views";

const MAX_LINKS = 100;

export type LinkResult = { ok: true; token?: string } | { ok: false; error: string };

// A private roadmap link for one audience. Admins only: a link with
// unpublished initiatives shows work the public roadmap hides.
export async function createRoadmapLink(input: { name: string; accountId: string | null; includeUnpublished: boolean }): Promise<LinkResult> {
  const { workspace, user } = await requireSession();
  if (!may(user, "settings.manage")) return { ok: false, error: "Your role can't share roadmap links." };
  const name = String(input.name ?? "").trim();
  if (!name) return { ok: false, error: "Name who the link is for." };
  if (name.length > 80) return { ok: false, error: "Name is too long (80 characters at most)." };

  let accountId: string | null = null;
  if (input.accountId) {
    const [a] = await db.select({ id: accounts.id }).from(accounts)
      .where(and(eq(accounts.workspaceId, workspace.id), eq(accounts.id, input.accountId))).limit(1);
    if (!a) return { ok: false, error: "That customer isn't in this workspace." };
    accountId = a.id;
  }

  const live = await db.select({ id: roadmapViews.id }).from(roadmapViews)
    .where(and(eq(roadmapViews.workspaceId, workspace.id), isNull(roadmapViews.revokedAt)));
  if (live.length >= MAX_LINKS) return { ok: false, error: `Limit of ${MAX_LINKS} links reached. Revoke one first.` };

  const token = newToken();
  const [row] = await db.insert(roadmapViews).values({
    workspaceId: workspace.id, name, token, accountId,
    includeUnpublished: !!input.includeUnpublished, createdByWorkspaceUserId: user.id,
  }).returning({ id: roadmapViews.id });
  await auditAs(workspace.id, user, {
    action: "roadmap_link.created",
    target: { type: "roadmap_link", id: row!.id, label: name },
    meta: { includeUnpublished: !!input.includeUnpublished, accountId },
  });
  revalidatePath("/settings/branding");
  return { ok: true, token };
}

export async function revokeRoadmapLink(id: string): Promise<LinkResult> {
  const { workspace, user } = await requireSession();
  if (!may(user, "settings.manage")) return { ok: false, error: "Your role can't revoke roadmap links." };
  if (typeof id !== "string" || !id) return { ok: false, error: "No link." };
  const [row] = await db.update(roadmapViews).set({ revokedAt: new Date() })
    .where(and(eq(roadmapViews.workspaceId, workspace.id), eq(roadmapViews.id, id), isNull(roadmapViews.revokedAt)))
    .returning({ id: roadmapViews.id, name: roadmapViews.name });
  if (!row) return { ok: false, error: "That link is already revoked." };
  await auditAs(workspace.id, user, { action: "roadmap_link.revoked", target: { type: "roadmap_link", id: row.id, label: row.name } });
  revalidatePath("/settings/branding");
  return { ok: true };
}
