"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, accounts, productAreas, workspaces } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { readPortal, type Portal } from "@/lib/portal/config";

export type Result = { ok: true } | { ok: false; error: string };

export async function savePortal(input: Portal): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (user.role !== "admin" || isDemo(workspace)) return { ok: false, error: "Only admins can change the portal." };
  const themes = await db.select({ id: productAreas.id }).from(productAreas)
    .where(and(eq(productAreas.workspaceId, workspace.id), isNull(productAreas.parentId)));
  const known = new Set(themes.map(t => t.id));
  const wanted = (input.privateAccounts ?? []).filter(a => typeof a === "string").slice(0, 500);
  const ours = wanted.length
    ? await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.workspaceId, workspace.id), inArray(accounts.id, wanted)))
    : [];
  const next = readPortal({
    enabled: input.enabled === true,
    approval: input.approval,
    boards: (input.boards ?? []).filter(b => known.has(b)),
    privateAccounts: ours.map(a => a.id),
  });
  await db.update(workspaces).set({ portal: next }).where(eq(workspaces.id, workspace.id));
  revalidatePath("/settings/portal");
  return { ok: true };
}
