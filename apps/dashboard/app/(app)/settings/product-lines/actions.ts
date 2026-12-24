"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, productAreas, productLines, workspaceUsers } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";

export type Result = { ok: true } | { ok: false; error: string };

const LIMIT = 30;
const UUID = /^[0-9a-f-]{36}$/i;

async function admin() {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "settings.manage") || isDemo(workspace)) throw new Error("forbidden");
  return workspace;
}

const done = () => { revalidatePath("/settings/product-lines"); revalidatePath("/insights/portfolio"); };

export async function saveLine(input: { id?: string; name: string; ownerId: string | null; themeIds: string[] }): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't change products." }; }
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) return { ok: false, error: "Name the product." };
  if (input.ownerId) {
    if (!UUID.test(input.ownerId)) return { ok: false, error: "That owner isn't in this workspace." };
    const [m] = await db.select({ id: workspaceUsers.id }).from(workspaceUsers)
      .where(and(eq(workspaceUsers.id, input.ownerId), eq(workspaceUsers.workspaceId, ws.id))).limit(1);
    if (!m) return { ok: false, error: "That owner isn't in this workspace." };
  }
  const themeIds = [...new Set((input.themeIds ?? []).filter(id => UUID.test(id)))].slice(0, 200);
  if (themeIds.length) {
    const found = await db.select({ id: productAreas.id }).from(productAreas)
      .where(and(eq(productAreas.workspaceId, ws.id), isNull(productAreas.parentId), inArray(productAreas.id, themeIds)));
    if (found.length !== themeIds.length) return { ok: false, error: "One of the areas no longer exists." };
  }
  const dupe = await db.select({ id: productLines.id }).from(productLines)
    .where(and(eq(productLines.workspaceId, ws.id), eq(productLines.name, name))).limit(1);
  if (dupe[0] && dupe[0].id !== input.id) return { ok: false, error: "A product with that name exists." };

  try {
  await db.transaction(async tx => {
    let id = input.id;
    if (id) {
      if (!UUID.test(id)) throw new Error("not found");
      const r = await tx.update(productLines).set({ name, ownerWorkspaceUserId: input.ownerId })
        .where(and(eq(productLines.id, id), eq(productLines.workspaceId, ws.id))).returning({ id: productLines.id });
      if (!r.length) throw new Error("not found");
    } else {
      const count = (await tx.select({ id: productLines.id }).from(productLines).where(eq(productLines.workspaceId, ws.id))).length;
      if (count >= LIMIT) throw new Error("limit");
      const [r] = await tx.insert(productLines).values({ workspaceId: ws.id, name, ownerWorkspaceUserId: input.ownerId, position: count }).returning({ id: productLines.id });
      id = r!.id;
    }
    // A theme belongs to one line: take the picked ones, let go of the rest.
    await tx.update(productAreas).set({ productLineId: null })
      .where(and(eq(productAreas.workspaceId, ws.id), eq(productAreas.productLineId, id)));
    if (themeIds.length) {
      await tx.update(productAreas).set({ productLineId: id })
        .where(and(eq(productAreas.workspaceId, ws.id), inArray(productAreas.id, themeIds)));
    }
  });
  } catch (e) {
    const m = (e as Error).message;
    return { ok: false, error: m === "limit" ? `A workspace can have ${LIMIT} products.` : "Product not found." };
  }
  done();
  return { ok: true };
}

export async function deleteLine(id: string): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't change products." }; }
  if (!UUID.test(id)) return { ok: false, error: "Product not found." };
  await db.delete(productLines).where(and(eq(productLines.id, id), eq(productLines.workspaceId, ws.id)));
  done();
  return { ok: true };
}
