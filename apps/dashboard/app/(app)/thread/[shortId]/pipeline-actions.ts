"use server";

import { may } from "@/lib/permissions";
import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, crmOpportunities, itemOpportunities, items } from "@crumb/db";
import { getActiveSession } from "@/lib/server";

// Link a CRM deal to a request, or unlink it. Admin and PM, like the other
// request properties. A link sits on the item it was made on; the request's
// pipeline counts the deals of its merged duplicates too.

type Result = { ok: true } | { ok: false; error: string };

async function target(itemShortId: string, opportunityId: string) {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "requests.edit")) return { error: "forbidden" as const };
  const [item] = await db
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.workspaceId, workspace.id), eq(items.shortId, itemShortId)))
    .limit(1);
  const [opp] = await db
    .select({ id: crmOpportunities.id })
    .from(crmOpportunities)
    .where(and(eq(crmOpportunities.workspaceId, workspace.id), eq(crmOpportunities.id, opportunityId)))
    .limit(1);
  if (!item || !opp) return { error: "not_found" as const };
  return { workspaceId: workspace.id, userId: user.id, itemId: item.id, opportunityId: opp.id };
}

export async function linkOpportunity(itemShortId: string, opportunityId: string): Promise<Result> {
  const t = await target(itemShortId, opportunityId);
  if ("error" in t) return { ok: false, error: t.error! };
  await db
    .insert(itemOpportunities)
    .values({ workspaceId: t.workspaceId, itemId: t.itemId, opportunityId: t.opportunityId, linkedBy: t.userId })
    .onConflictDoNothing();
  revalidatePath(`/thread/${itemShortId}`);
  revalidatePath("/inbox");
  return { ok: true };
}

export async function unlinkOpportunity(itemShortId: string, opportunityId: string): Promise<Result> {
  const t = await target(itemShortId, opportunityId);
  if ("error" in t) return { ok: false, error: t.error! };
  // The link may sit on a duplicate merged into this request.
  await db.execute(sql`
    DELETE FROM item_opportunities io USING items g
    WHERE io.item_id = g.id AND io.opportunity_id = ${t.opportunityId}
      AND (g.id = ${t.itemId} OR g.merged_into_id = ${t.itemId})
  `);
  revalidatePath(`/thread/${itemShortId}`);
  revalidatePath("/inbox");
  return { ok: true };
}
