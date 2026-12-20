"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db, workspaces, retentionRules } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { isRedactKind } from "@/lib/privacy/redact";
import { AI_SOURCES } from "@/lib/privacy/policy";
import { MAX_RETENTION_DAYS, MIN_RETENTION_DAYS, RETENTION_KINDS } from "@/lib/privacy/retention";
import { deleteSubject, exportSubject, findSubject, normalizeSubject, type SubjectSummary } from "@/lib/privacy/subject";

type Result<T = undefined> = { ok: true; value?: T } | { ok: false; error: string };

async function admin() {
  const s = await requireSession();
  if (s.user.role !== "admin") return null;
  return s;
}
const ADMIN_ONLY = { ok: false as const, error: "Only workspace admins can change privacy settings." };

export async function saveAiSettings(input: { aiDisabled: boolean; aiFallbackDisabled: boolean; aiOffSources: string[] }): Promise<Result> {
  const s = await admin();
  if (!s) return ADMIN_ONLY;
  const known = new Set<string>(AI_SOURCES.map(x => x.key));
  const off = [...new Set((input.aiOffSources ?? []).filter(k => known.has(k)))];
  await db.update(workspaces).set({
    aiDisabled: input.aiDisabled === true,
    aiFallbackDisabled: input.aiFallbackDisabled === true,
    aiOffSources: off.length ? off : null,
  }).where(eq(workspaces.id, s.workspace.id));
  revalidatePath("/settings/privacy");
  return { ok: true };
}

export async function saveRedaction(kinds: string[]): Promise<Result> {
  const s = await admin();
  if (!s) return ADMIN_ONLY;
  const clean = [...new Set((kinds ?? []).filter(isRedactKind))];
  await db.update(workspaces).set({ redactKinds: clean }).where(eq(workspaces.id, s.workspace.id));
  revalidatePath("/settings/privacy");
  return { ok: true };
}

export async function addRetentionRule(input: { kind: string; source: string; days: number }): Promise<Result> {
  const s = await admin();
  if (!s) return ADMIN_ONLY;
  if (!(RETENTION_KINDS as readonly string[]).includes(input.kind)) return { ok: false, error: "Pick what to delete." };
  const source = input.kind === "replays" ? "*" : input.source;
  if (source !== "*" && !AI_SOURCES.some(x => x.key === source)) return { ok: false, error: "Pick a source." };
  const days = Math.floor(Number(input.days));
  if (!Number.isFinite(days) || days < MIN_RETENTION_DAYS || days > MAX_RETENTION_DAYS) {
    return { ok: false, error: `Keep between ${MIN_RETENTION_DAYS} and ${MAX_RETENTION_DAYS} days.` };
  }
  await db.insert(retentionRules).values({ workspaceId: s.workspace.id, kind: input.kind, source, days })
    .onConflictDoUpdate({ target: [retentionRules.workspaceId, retentionRules.kind, retentionRules.source], set: { days } });
  revalidatePath("/settings/privacy");
  return { ok: true };
}

export async function removeRetentionRule(id: string): Promise<Result> {
  const s = await admin();
  if (!s) return ADMIN_ONLY;
  await db.delete(retentionRules).where(and(eq(retentionRules.id, id), eq(retentionRules.workspaceId, s.workspace.id)));
  revalidatePath("/settings/privacy");
  return { ok: true };
}

export async function findPerson(email: string): Promise<Result<SubjectSummary>> {
  const s = await admin();
  if (!s) return ADMIN_ONLY;
  const e = normalizeSubject(email);
  if (!e) return { ok: false, error: "Enter an email address." };
  return { ok: true, value: await findSubject(s.workspace.id, e) };
}

export async function exportPerson(email: string): Promise<Result<string>> {
  const s = await admin();
  if (!s) return ADMIN_ONLY;
  const e = normalizeSubject(email);
  if (!e) return { ok: false, error: "Enter an email address." };
  return { ok: true, value: JSON.stringify(await exportSubject(s.workspace.id, e), null, 2) };
}

export async function deletePerson(email: string): Promise<Result<{ counts: Record<string, number>; backupWindowDays: number | null }>> {
  const s = await admin();
  if (!s) return ADMIN_ONLY;
  const e = normalizeSubject(email);
  if (!e) return { ok: false, error: "Enter an email address." };
  const r = await deleteSubject(s.workspace.id, e, { workspaceUserId: s.user.id });
  revalidatePath("/settings/privacy");
  return { ok: true, value: r };
}
