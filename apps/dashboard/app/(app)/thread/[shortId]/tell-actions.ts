"use server";

import { may } from "@/lib/permissions";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { getActiveSession } from "@/lib/server";
import { originFromHeaders } from "@/lib/origin";
import { tellPeople, type VendorRole } from "@/lib/items/mutations";

/** The Tell step: email who Crumb may email, record who a teammate answered by hand. */
export async function tell(input: { shortId: string; email: string[]; byHand: string[] }) {
  const { workspace, user } = await getActiveSession();
  const r = await tellPeople(
    { workspaceId: workspace.id, actorWorkspaceUserId: user.id, role: user.role, perms: user.perms },
    { itemShortId: input.shortId, email: input.email, byHand: input.byHand, origin: originFromHeaders(await headers()) },
  );
  if (r.ok) {
    revalidatePath("/thread/[shortId]", "page");
    revalidatePath("/initiatives/tell");
    revalidatePath("/home");
    revalidatePath("/insights");
  }
  return r;
}
