"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db, workspaces, workspaceUsers } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { isHomeCard } from "@/lib/home-cards";

type Result = { ok: true } | { ok: false; error: string };

const clean = (ids: string[], max: number) => [...new Set(ids.filter(isHomeCard))].slice(0, max);

/**
 * Edit Home's mockup, saved. Everyone: their own order, widths and one extra
 * card (pin). Admins also set the team's cards, order and widths from the
 * same layout, minus their own extra card.
 */
export async function saveLayout(order: string[], wide: string[], pin: string | null): Promise<Result> {
  const { workspace, user } = await requireSession();
  if (pin != null && !isHomeCard(pin)) return { ok: false, error: "unknown_card" };
  const mine = clean(order, 13);
  const myWide = clean(wide, 13).filter(id => mine.includes(id));
  if (may(user, "settings.manage")) {
    const team = mine.filter(id => id !== pin).slice(0, 12);
    if (!team.length) return { ok: false, error: "no_cards" };
    await db.update(workspaces)
      .set({ homeCards: team, homeWide: myWide.filter(id => team.includes(id)) })
      .where(eq(workspaces.id, workspace.id));
  }
  await db.update(workspaceUsers)
    .set({ homeOrder: mine.length ? mine : null, homeWide: myWide, homePin: pin })
    .where(eq(workspaceUsers.id, user.id));
  revalidatePath("/home");
  return { ok: true };
}

/** Anyone: the order of the cards on their own Home, as they dragged them. */
export async function saveOrder(ids: string[]): Promise<Result> {
  const { user } = await requireSession();
  const list = clean(ids, 13);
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

/** Admins: hide the Setup card on Home. Settings still shows the checklist. */
export async function skipSetup(): Promise<Result> {
  const { workspace, user } = await requireSession();
  if (!may(user, "settings.manage")) return { ok: false, error: "admin_only" };
  await db.update(workspaces).set({ setupSkippedAt: new Date() }).where(eq(workspaces.id, workspace.id));
  revalidatePath("/home");
  return { ok: true };
}
