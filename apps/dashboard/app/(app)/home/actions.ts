"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db, workspaces, workspaceUsers } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { isHomeCard } from "@/lib/home-cards";

type Result = { ok: true } | { ok: false; error: string };

/** Admins: the team's Home cards, in order. An empty list goes back to the default. */
export async function saveTeamCards(ids: string[]): Promise<Result> {
  const { workspace, user } = await requireSession();
  if (user.role !== "admin") return { ok: false, error: "admin_only" };
  const list = [...new Set(ids.filter(isHomeCard))].slice(0, 12);
  await db.update(workspaces).set({ homeCards: list.length ? list : null }).where(eq(workspaces.id, workspace.id));
  revalidatePath("/home");
  return { ok: true };
}

/** Anyone: the order of the cards on their own Home, as they dragged them. */
export async function saveOrder(ids: string[]): Promise<Result> {
  const { user } = await requireSession();
  const list = [...new Set(ids.filter(isHomeCard))].slice(0, 13);
  await db.update(workspaceUsers).set({ homeOrder: list.length ? list : null }).where(eq(workspaceUsers.id, user.id));
  revalidatePath("/home");
  return { ok: true };
}

/** Anyone: one extra card on their own Home, or none. */
export async function savePin(id: string | null): Promise<Result> {
  const { user } = await requireSession();
  if (id != null && !isHomeCard(id)) return { ok: false, error: "unknown_card" };
  await db.update(workspaceUsers).set({ homePin: id }).where(eq(workspaceUsers.id, user.id));
  revalidatePath("/home");
  return { ok: true };
}
