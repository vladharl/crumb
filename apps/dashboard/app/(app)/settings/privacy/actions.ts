"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db, workspaces, retentionRules, workspaceUsers } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { auditAs } from "@/lib/audit-server";
import { isRedactKind } from "@/lib/privacy/redact";
import { AI_SOURCES } from "@/lib/privacy/policy";
import { phiEntitled } from "@/lib/privacy/phi-gate";
import { vaultReady } from "@/lib/privacy/vault";
import { finishSpotCheck, markSpotItem, startSpotCheck } from "@/lib/privacy/spot-check";
import { MAX_RETENTION_DAYS, MIN_RETENTION_DAYS, RETENTION_KINDS } from "@/lib/privacy/retention";
import { deleteSubject, exportSubject, findSubject, normalizeSubject, subjectHash, type SubjectSummary } from "@/lib/privacy/subject";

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
  await auditAs(s.workspace.id, s.user, { action: "privacy.updated", meta: { ai_disabled: input.aiDisabled === true, ai_fallback_disabled: input.aiFallbackDisabled === true, ai_off_sources: off } });
  revalidatePath("/settings/privacy");
  return { ok: true };
}

export async function saveRedaction(kinds: string[]): Promise<Result> {
  const s = await admin();
  if (!s) return ADMIN_ONLY;
  // "phi" is set on the Health information card: keep it as it is.
  const clean: string[] = [...new Set((kinds ?? []).filter(k => isRedactKind(k) && k !== "phi"))];
  if (s.workspace.redactKinds.includes("phi")) clean.push("phi");
  await db.update(workspaces).set({ redactKinds: clean }).where(eq(workspaces.id, s.workspace.id));
  await auditAs(s.workspace.id, s.user, { action: "privacy.updated", meta: { redact_kinds: clean } });
  revalidatePath("/settings/privacy");
  return { ok: true };
}

export async function addRetentionRule(input: { kind: string; source: string; days: number }): Promise<Result> {
  const s = await admin();
  if (!s) return ADMIN_ONLY;
  if (!(RETENTION_KINDS as readonly string[]).includes(input.kind)) return { ok: false, error: "Pick what to delete." };
  const source = input.kind === "replays" || input.kind === "logs" ? "*" : input.source;
  if (source !== "*" && !AI_SOURCES.some(x => x.key === source)) return { ok: false, error: "Pick a source." };
  const days = Math.floor(Number(input.days));
  if (!Number.isFinite(days) || days < MIN_RETENTION_DAYS || days > MAX_RETENTION_DAYS) {
    return { ok: false, error: `Keep between ${MIN_RETENTION_DAYS} and ${MAX_RETENTION_DAYS} days.` };
  }
  await db.insert(retentionRules).values({ workspaceId: s.workspace.id, kind: input.kind, source, days })
    .onConflictDoUpdate({ target: [retentionRules.workspaceId, retentionRules.kind, retentionRules.source], set: { days } });
  await auditAs(s.workspace.id, s.user, { action: "retention.rule_added", meta: { kind: input.kind, source, days } });
  revalidatePath("/settings/privacy");
  return { ok: true };
}

export async function removeRetentionRule(id: string): Promise<Result> {
  const s = await admin();
  if (!s) return ADMIN_ONLY;
  const [gone] = await db.delete(retentionRules).where(and(eq(retentionRules.id, id), eq(retentionRules.workspaceId, s.workspace.id)))
    .returning({ kind: retentionRules.kind, source: retentionRules.source, days: retentionRules.days });
  if (gone) await auditAs(s.workspace.id, s.user, { action: "retention.rule_removed", meta: gone });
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
  const data = await exportSubject(s.workspace.id, e);
  await auditAs(s.workspace.id, s.user, { action: "data_request.exported", target: { type: "person", label: subjectHash(e).slice(0, 12) } });
  return { ok: true, value: JSON.stringify(data, null, 2) };
}

export async function deletePerson(email: string): Promise<Result<{ counts: Record<string, number>; backupWindowDays: number | null }>> {
  const s = await admin();
  if (!s) return ADMIN_ONLY;
  const e = normalizeSubject(email);
  if (!e) return { ok: false, error: "Enter an email address." };
  const r = await deleteSubject(s.workspace.id, e, { workspaceUserId: s.user.id });
  await auditAs(s.workspace.id, s.user, { action: "data_request.erased", target: { type: "person", label: subjectHash(e).slice(0, 12) }, meta: { counts: r.counts } });
  revalidatePath("/settings/privacy");
  return { ok: true, value: r };
}

const VAULT_DAYS = [7, 30, 90, 365];

export async function savePhi(input: { on: boolean; scanFiles: boolean; vault: boolean; vaultDays: number; reviewerIds: string[] }): Promise<Result> {
  const s = await admin();
  if (!s) return ADMIN_ONLY;
  if (!phiEntitled(s.workspace)) return { ok: false, error: "Health information protection is part of Crumb Enterprise." };
  if (!VAULT_DAYS.includes(Number(input.vaultDays))) return { ok: false, error: "Pick how long to keep originals." };
  if (input.vault && !vaultReady()) return { ok: false, error: "The vault needs CRUMB_ENCRYPTION_KEY on the server." };
  const members = await db.select({ id: workspaceUsers.id }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, s.workspace.id));
  const known = new Set(members.map(m => m.id));
  const reviewerIds = [...new Set((input.reviewerIds ?? []).filter(id => known.has(id)))];
  const kinds = s.workspace.redactKinds.filter(k => k !== "phi");
  if (input.on) kinds.push("phi");
  await db.update(workspaces).set({
    redactKinds: kinds,
    phiScanFiles: input.scanFiles === true,
    phiVault: input.vault === true,
    phiVaultDays: Number(input.vaultDays),
    phiReviewerIds: reviewerIds,
  }).where(eq(workspaces.id, s.workspace.id));
  await auditAs(s.workspace.id, s.user, {
    action: "privacy.updated",
    meta: { phi: input.on === true, phi_scan_files: input.scanFiles === true, phi_vault: input.vault === true, phi_vault_days: Number(input.vaultDays), phi_reviewers: reviewerIds.length },
  });
  revalidatePath("/settings/privacy");
  return { ok: true };
}

// ─── PHI spot checks (reviewers; lib/privacy/spot-check checks who) ──────────
export async function startSpotCheckAction(size: number): Promise<Result<string>> {
  const s = await requireSession();
  const r = await startSpotCheck(s.workspace.id, s.user, size);
  if (!r.ok) return r;
  revalidatePath("/settings/privacy");
  return { ok: true, value: r.id };
}

export async function markSpotItemAction(id: string, itemId: string, mark: "clean" | "missed", note: string): Promise<Result> {
  const s = await requireSession();
  const r = await markSpotItem(s.workspace.id, s.user, id, itemId, mark === "missed" ? "missed" : "clean", note);
  if (!r.ok) return r;
  revalidatePath(`/settings/privacy/spot-check/${id}`);
  return { ok: true };
}

export async function finishSpotCheckAction(id: string): Promise<Result> {
  const s = await requireSession();
  const r = await finishSpotCheck(s.workspace.id, s.user, id);
  if (!r.ok) return r;
  revalidatePath("/settings/privacy");
  revalidatePath(`/settings/privacy/spot-check/${id}`);
  return { ok: true };
}
