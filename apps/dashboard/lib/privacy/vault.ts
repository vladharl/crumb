import "server-only";
import { and, asc, eq, inArray, isNotNull, lt } from "drizzle-orm";
import { db, items, itemLogs, replies, attachments, itemEmbeddings, phiVault, phiIncidents, workspaces, type Workspace } from "@crumb/db";
import { isEncryptionConfigured, open, seal } from "@/lib/crypto-at-rest";
import { deleteBytes, getBytes, newStorageKey, putBytes } from "@/lib/storage";
import { emitEvent } from "@/lib/webhooks";
import { recordAudit } from "@/lib/audit";
import { auditAs } from "@/lib/audit-server";
import { log } from "@/lib/log";
import { phiOn, isPhiReviewer } from "./phi-gate";
import { redactPhi, redactTerms } from "./phi";

// The health information vault and PHI reports (Settings > Privacy and AI,
// the thread's "Report missed PHI"). Tables: phi_vault, phi_incidents.
//
// Vault: when redaction or OCR changes customer text or a file, the original
// is kept here, sealed with CRUMB_ENCRYPTION_KEY, for phi_vault_days, if the
// workspace turned the vault on. Without a key nothing is kept. Only PHI
// reviewers open an original, with a reason, and each opening goes in the
// security log (phi.original_viewed).
//
// Reports: anyone on the team can report PHI that redaction missed. The
// request is quarantined at once: its title, body and replies move into the
// vault and every view, export, AI call and webhook sees a placeholder. A
// reviewer then confirms it (names the missed terms, which are removed for
// good) or releases it (a false alarm: the text comes back as it was).

export const QUARANTINED_TITLE = "Quarantined for PHI review";
export const QUARANTINED_BODY = "This request was reported for health information that redaction missed. A reviewer is checking it.";
const MIN_REASON = 5;
const DAY = 86_400_000;

type Actor = { id: string; name: string; email?: string | null; role: string };
type VaultWs = Pick<Workspace, "id" | "slug" | "enterprise" | "redactKinds" | "phiVault" | "phiVaultDays" | "phiReviewerIds">;
type Ref = { itemId?: string | null; replyId?: string | null; attachmentId?: string | null };

export function vaultReady(): boolean {
  return isEncryptionConfigured();
}

async function vaultWs(workspaceId: string): Promise<VaultWs | null> {
  const [ws] = await db.select({
    id: workspaces.id, slug: workspaces.slug, enterprise: workspaces.enterprise, redactKinds: workspaces.redactKinds,
    phiVault: workspaces.phiVault, phiVaultDays: workspaces.phiVaultDays, phiReviewerIds: workspaces.phiReviewerIds,
  }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  return ws ?? null;
}

function keeps(ws: VaultWs): boolean {
  return phiOn(ws) && ws.phiVault && vaultReady();
}

/**
 * Keep the originals of text that redaction changed, for each field given as
 * [field, original, stored]. Called by the intake paths after their insert.
 */
export async function keepOriginals(workspaceId: string, ref: Ref, fields: [field: "title" | "body" | "reply", original: string, stored: string][]): Promise<void> {
  const changed = fields.filter(([, a, b]) => a !== b);
  if (!changed.length) return;
  const ws = await vaultWs(workspaceId);
  if (!ws || !keeps(ws)) return;
  const expiresAt = new Date(Date.now() + ws.phiVaultDays * DAY);
  await db.insert(phiVault).values(changed.map(([field, original]) => ({
    workspaceId, itemId: ref.itemId ?? null, replyId: ref.replyId ?? null,
    why: "redacted", field, sealed: seal(original), kinds: redactPhi(original).kinds, expiresAt,
  })));
}

/**
 * Keep the original bytes of an uploaded file that OCR covered ("redacted")
 * or could not read ("held"). A held file is kept whatever the vault setting:
 * it is the only copy, and only a reviewer opens it.
 */
export async function keepFile(workspaceId: string, attachmentId: string, why: "redacted" | "held", bytes: Buffer, contentType: string, kinds: string[]): Promise<void> {
  const ws = await vaultWs(workspaceId);
  if (!ws) return;
  if (why === "redacted" && !keeps(ws)) return;
  const key = `phi-vault/${newStorageKey("original.bin")}`;
  await putBytes({ key, bytes: Buffer.from(seal(bytes.toString("base64")), "utf8"), contentType: "application/octet-stream" });
  await db.insert(phiVault).values({
    workspaceId, attachmentId, why, field: "file", sealed: seal(JSON.stringify({ key, contentType })), kinds,
    expiresAt: why === "redacted" ? new Date(Date.now() + ws.phiVaultDays * DAY) : null,
  });
}

/** Whether an attachment is held for review (its stored bytes are sealed). */
export async function heldAttachment(attachmentId: string): Promise<boolean> {
  const [row] = await db.select({ id: phiVault.id }).from(phiVault)
    .where(and(eq(phiVault.attachmentId, attachmentId), eq(phiVault.why, "held"))).limit(1);
  return !!row;
}

export type Original =
  | { kind: "text"; field: string; text: string }
  | { kind: "file"; contentType: string; dataUrl: string | null; filename: string | null };

/** Open one original for a reviewer, with a reason. Logged. */
export async function openOriginal(workspaceId: string, user: Actor, vaultId: string, reason: string): Promise<{ ok: true; original: Original } | { ok: false; error: string }> {
  const ws = await vaultWs(workspaceId);
  if (!ws || !isPhiReviewer(ws, user)) return { ok: false, error: "Only PHI reviewers can open originals." };
  const why = reason.trim();
  if (why.length < MIN_REASON) return { ok: false, error: "Say why you need the original." };
  const [row] = await db.select({ v: phiVault, shortId: items.shortId, filename: attachments.filename })
    .from(phiVault)
    .leftJoin(items, eq(items.id, phiVault.itemId))
    .leftJoin(attachments, eq(attachments.id, phiVault.attachmentId))
    .where(and(eq(phiVault.id, vaultId), eq(phiVault.workspaceId, workspaceId))).limit(1);
  if (!row) return { ok: false, error: "That original is gone. Originals are deleted when they expire." };

  await auditAs(workspaceId, user, {
    action: "phi.original_viewed",
    target: { type: row.v.itemId ? "item" : "attachment", id: row.v.itemId ?? row.v.attachmentId, label: row.shortId ?? row.filename },
    meta: { vault_id: row.v.id, field: row.v.field, reason: why.slice(0, 500) },
  });

  if (row.v.field !== "file") return { ok: true, original: { kind: "text", field: row.v.field, text: open(row.v.sealed) } };
  const { key, contentType } = JSON.parse(open(row.v.sealed)) as { key: string; contentType: string };
  const sealed = await getBytes(key);
  const b64 = sealed ? open(sealed.toString("utf8")) : null;
  const viewable = /^image\/(png|jpe?g|gif|webp)$/i.test(contentType) || contentType === "application/pdf";
  return {
    ok: true,
    original: { kind: "file", contentType, filename: row.filename, dataUrl: b64 && viewable ? `data:${contentType};base64,${b64}` : null },
  };
}

// ─── reports and quarantine ─────────────────────────────────

export async function reportPhi(workspaceId: string, user: Actor, itemId: string, note: string): Promise<{ ok: true; incidentId: string } | { ok: false; error: string }> {
  const ws = await vaultWs(workspaceId);
  if (!ws || !phiOn(ws)) return { ok: false, error: "Health information protection is off for this workspace." };
  const [item] = await db.select().from(items).where(and(eq(items.id, itemId), eq(items.workspaceId, workspaceId))).limit(1);
  if (!item) return { ok: false, error: "Request not found." };
  if (item.quarantinedAt) return { ok: false, error: "This request is already quarantined." };

  const incidentId = await db.transaction(async (tx) => {
    const [inc] = await tx.insert(phiIncidents).values({
      workspaceId, itemId, itemShortId: item.shortId, reportedById: user.id, note: note.trim().slice(0, 1000),
    }).returning({ id: phiIncidents.id });
    const reps = await tx.select({ id: replies.id, body: replies.body }).from(replies).where(eq(replies.itemId, itemId));
    await tx.insert(phiVault).values([
      { workspaceId, itemId, incidentId: inc!.id, why: "quarantine", field: "title", sealed: seal(item.title) },
      { workspaceId, itemId, incidentId: inc!.id, why: "quarantine", field: "body", sealed: seal(item.body) },
      ...reps.map(r => ({ workspaceId, itemId, replyId: r.id, incidentId: inc!.id, why: "quarantine", field: "reply", sealed: seal(r.body) })),
    ]);
    await tx.update(items).set({ title: QUARANTINED_TITLE, body: QUARANTINED_BODY, quarantinedAt: new Date() }).where(eq(items.id, itemId));
    if (reps.length) await tx.update(replies).set({ body: QUARANTINED_TITLE }).where(eq(replies.itemId, itemId));
    // The embedding was made from the text: drop it so search can't find it.
    await tx.delete(itemEmbeddings).where(eq(itemEmbeddings.itemId, itemId));
    // Page logs from before protection was on: gone for good, not held.
    await tx.delete(itemLogs).where(eq(itemLogs.itemId, itemId));
    return inc!.id;
  });

  await auditAs(workspaceId, user, { action: "phi.reported", target: { type: "item", id: item.id, label: item.shortId }, meta: { incident_id: incidentId } });
  void emitEvent(workspaceId, {
    type: "phi.quarantined", workspace: ws.slug, at: new Date().toISOString(),
    item: { short_id: item.shortId }, incident: { id: incidentId, reported_by: user.name },
  });
  return { ok: true, incidentId };
}

async function openIncident(workspaceId: string, user: Actor, incidentId: string) {
  const ws = await vaultWs(workspaceId);
  if (!ws || !isPhiReviewer(ws, user)) return { error: "Only PHI reviewers can resolve reports." } as const;
  const [inc] = await db.select().from(phiIncidents)
    .where(and(eq(phiIncidents.id, incidentId), eq(phiIncidents.workspaceId, workspaceId))).limit(1);
  if (!inc) return { error: "Report not found." } as const;
  if (inc.status !== "open") return { error: "This report is already resolved." } as const;
  const rows = await db.select().from(phiVault).where(eq(phiVault.incidentId, incidentId)).orderBy(asc(phiVault.createdAt));
  return { ws, inc, rows } as const;
}

/**
 * Resolve an open report. "release": a false alarm, the text comes back as it
 * was. "confirm": the reviewer's terms are removed (and PHI redaction runs
 * again), the incident stays on record.
 */
export async function resolvePhi(
  workspaceId: string, user: Actor, incidentId: string,
  input: { outcome: "release" | "confirm"; terms?: string[]; note?: string },
): Promise<{ ok: true; removed: number } | { ok: false; error: string }> {
  const o = await openIncident(workspaceId, user, incidentId);
  if ("error" in o) return { ok: false, error: o.error as string };
  const { ws, inc, rows } = o;
  const terms = (input.terms ?? []).map(t => t.trim()).filter(t => t.length >= 2).slice(0, 50);
  if (input.outcome === "confirm" && !terms.length) return { ok: false, error: "Name at least one missed term to remove." };

  let removed = 0;
  const fix = (s: string) => {
    if (input.outcome === "release") return s;
    const t = redactTerms(s, terms);
    const p = redactPhi(t.text);
    removed += t.count + p.count;
    return p.text;
  };

  await db.transaction(async (tx) => {
    for (const r of rows) {
      const original = open(r.sealed);
      const text = fix(original);
      if (r.field === "title" && inc.itemId) await tx.update(items).set({ title: text || "Untitled" }).where(eq(items.id, inc.itemId));
      if (r.field === "body" && inc.itemId) await tx.update(items).set({ body: text }).where(eq(items.id, inc.itemId));
      if (r.field === "reply" && r.replyId) await tx.update(replies).set({ body: text }).where(eq(replies.id, r.replyId));
    }
    if (inc.itemId) await tx.update(items).set({ quarantinedAt: null, updatedAt: new Date() }).where(eq(items.id, inc.itemId));
    // A confirmed report keeps its originals as ordinary vault entries (if the
    // vault is on), so they expire like the rest. Released ones go now.
    if (input.outcome === "confirm" && keeps(ws)) {
      await tx.update(phiVault).set({ why: "redacted", incidentId: null, expiresAt: new Date(Date.now() + ws.phiVaultDays * DAY) })
        .where(eq(phiVault.incidentId, incidentId));
    } else {
      await tx.delete(phiVault).where(eq(phiVault.incidentId, incidentId));
    }
    await tx.update(phiIncidents).set({
      status: input.outcome === "confirm" ? "confirmed" : "released",
      resolvedById: user.id, resolvedAt: new Date(), resolution: (input.note ?? "").trim().slice(0, 1000) || null, removedCount: removed,
    }).where(eq(phiIncidents.id, incidentId));
  });

  await auditAs(workspaceId, user, {
    action: input.outcome === "confirm" ? "phi.confirmed" : "phi.released",
    target: { type: "item", id: inc.itemId, label: inc.itemShortId }, meta: { incident_id: incidentId, removed },
  });
  void emitEvent(workspaceId, {
    type: "phi.resolved", workspace: ws.slug, at: new Date().toISOString(),
    item: { short_id: inc.itemShortId }, incident: { id: incidentId, outcome: input.outcome === "confirm" ? "confirmed" : "released", removed },
  });
  return { ok: true, removed };
}

// ─── sweep ──────────────────────────────────────────────────

/** Delete expired originals (and their sealed files). Run by the hourly sweep. */
export async function sweepVault(opts: { limit?: number } = {}): Promise<{ deleted: number }> {
  const expired = await db.select({ id: phiVault.id, workspaceId: phiVault.workspaceId, field: phiVault.field, sealed: phiVault.sealed })
    .from(phiVault)
    .where(and(isNotNull(phiVault.expiresAt), lt(phiVault.expiresAt, new Date())))
    .limit(opts.limit ?? 500);
  if (!expired.length) return { deleted: 0 };
  for (const r of expired.filter(x => x.field === "file")) {
    try { await deleteBytes((JSON.parse(open(r.sealed)) as { key: string }).key); }
    catch (e) { log.warn("phi vault file delete failed", { scope: "crumb/phi", id: r.id, error: String(e) }); }
  }
  await db.delete(phiVault).where(inArray(phiVault.id, expired.map(r => r.id)));
  const perWs = new Map<string, number>();
  for (const r of expired) perWs.set(r.workspaceId, (perWs.get(r.workspaceId) ?? 0) + 1);
  for (const [workspaceId, n] of perWs) {
    await recordAudit(workspaceId, { action: "phi.originals_expired", actor: { type: "system", label: "Crumb" }, meta: { count: n } });
  }
  return { deleted: expired.length };
}
