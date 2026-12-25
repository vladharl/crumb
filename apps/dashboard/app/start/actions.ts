"use server";

import { revalidatePath } from "next/cache";
import { asc, eq } from "drizzle-orm";
import { db, routingRules, workspaces, workspaceUsers } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { may } from "@/lib/permissions";
import { isDemo } from "@/lib/demo";
import { auditAs } from "@/lib/audit-server";
import { matchesEverything } from "@/lib/routing";
import { isAnswer, QUESTIONS, readSetup, type SetupQuestion } from "@/lib/setup";
import { readPortal } from "@/lib/portal/config";
import { savePortal } from "@/app/(app)/settings/portal/actions";
import { deleteRule, saveRule } from "@/app/(app)/automation/actions";

type Result = { ok: true } | { ok: false; error: string };
const NO = { ok: false, error: "Your role can't change this." } as const;

async function admin() {
  const { workspace, user } = await getActiveSession();
  return may(user, "settings.manage") && !isDemo(workspace) ? { workspace, user } : null;
}

/** The answer to one question: which tool, or "none". */
export async function saveAnswer(question: SetupQuestion, value: string): Promise<Result> {
  const a = await admin();
  if (!a) return NO;
  if (!QUESTIONS.includes(question) || !isAnswer(question, value)) return { ok: false, error: "Pick one from the list." };
  await db.update(workspaces).set({ setup: { ...readSetup(a.workspace.setup), [question]: value } }).where(eq(workspaces.id, a.workspace.id));
  revalidatePath("/start");
  return { ok: true };
}

/** The guide is done: Home moves on to what comes next, and the menu tour stays closed. */
export async function finishSetup(): Promise<Result> {
  const a = await admin();
  if (!a) return NO;
  const now = new Date();
  await db.update(workspaces).set({ setup: { ...readSetup(a.workspace.setup), finishedAt: now.toISOString() } }).where(eq(workspaces.id, a.workspace.id));
  await db.update(workspaceUsers).set({ guideCompletedAt: now }).where(eq(workspaceUsers.id, a.user.id));
  revalidatePath("/home");
  return { ok: true };
}

/** Turns the public ideas page on, and leaves its other settings alone. */
export async function publishIdeasPage(): Promise<Result> {
  const a = await admin();
  if (!a) return NO;
  return savePortal({ ...readPortal(a.workspace.portal), enabled: true });
}

/** Also email customers whose request came from a connected tool or a file. */
export async function setEmailOthers(on: boolean): Promise<Result> {
  const a = await admin();
  if (!a) return NO;
  await db.update(workspaces).set({ emailOtherSources: on === true }).where(eq(workspaces.id, a.workspace.id));
  await auditAs(a.workspace.id, a.user, { action: "customer_email.updated", meta: { emailOtherSources: on === true } });
  revalidatePath("/settings");
  revalidatePath("/start");
  return { ok: true };
}

/**
 * Who gets new requests: one rule without conditions, last in the list, so any
 * rule the team adds later wins over it. Null removes it.
 */
export async function setNewRequestsTo(memberId: string | null): Promise<Result> {
  const { workspace } = await getActiveSession();
  const rules = await db.select().from(routingRules).where(eq(routingRules.workspaceId, workspace.id)).orderBy(asc(routingRules.position));
  const mine = rules.find(r => matchesEverything(r.match) && r.assigneeId && !r.queueId);
  const r = !memberId
    ? mine ? await deleteRule(mine.id) : { ok: true as const }
    : await saveRule({
        id: mine?.id, name: mine?.name ?? "All other requests", match: mine?.match ?? {}, queueId: null, assigneeId: memberId,
        setType: mine?.setType ?? null, outcome: mine?.outcome ?? null, enabled: true,
      });
  revalidatePath("/start");
  return r;
}
