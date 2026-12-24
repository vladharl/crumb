"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db, workspaces } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { readContact, readLine, toStored, type Line } from "@/lib/line/config";

export type Result = { ok: true } | { ok: false; error: string };

export async function saveLine(input: Line): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "settings.manage") || isDemo(workspace)) return { ok: false, error: "Your role can't change the chat assistant." };
  for (const c of [input.salesContact, input.supportContact]) {
    if (c && c.trim() && !readContact(c)) return { ok: false, error: "Use an email address or an https:// link for the contacts." };
  }
  const next = readLine({
    enabled: input.enabled === true,
    greeting: input.greeting,
    safetyEmails: input.safetyEmails,
    accountName: input.accountName,
    dailyCap: input.dailyCap,
    salesContact: input.salesContact,
    supportContact: input.supportContact,
  });
  await db.update(workspaces).set({ line: toStored(next) }).where(eq(workspaces.id, workspace.id));
  revalidatePath("/settings/line");
  return { ok: true };
}
