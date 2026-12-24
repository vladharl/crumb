"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db, accountUsers, items } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { moderatePost, type Moderation } from "@/lib/portal/server";

export type Result = { ok: true } | { ok: false; error: string };

// Approve, reject, lock or hide a portal post. Ban also turns the author away
// from the portal, the widget and email (account_users.blocked_at).
export async function moderate(itemId: string, action: Moderation | "ban"): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "requests.edit") || isDemo(workspace)) return { ok: false, error: "You can't moderate the portal." };
  if (action === "ban") {
    const [it] = await db.select({ submitterId: items.submitterId }).from(items)
      .where(and(eq(items.id, itemId), eq(items.workspaceId, workspace.id))).limit(1);
    if (!it) return { ok: false, error: "That post is gone." };
    await db.update(accountUsers).set({ blockedAt: new Date() }).where(eq(accountUsers.id, it.submitterId));
    await moderatePost(workspace.id, itemId, "reject");
  } else if (!(await moderatePost(workspace.id, itemId, action))) {
    return { ok: false, error: "That post is gone." };
  }
  revalidatePath("/settings/portal");
  revalidatePath("/thread/[shortId]", "page");
  return { ok: true };
}
