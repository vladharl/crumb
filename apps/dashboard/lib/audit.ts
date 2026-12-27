import "server-only";
import { and, asc, desc, eq, gt, lt, sql } from "drizzle-orm";
import { db, auditEvents, workspaces, type AuditEvent } from "@crumb/db";
import type { AuditAction } from "./audit-catalog";
import { emitEvent } from "./webhooks";
import { log } from "./log";
import { GENESIS, hashEvent, type Hashed } from "./audit-hash";
export { GENESIS, hashEvent, canonical } from "./audit-hash";

// The security audit log: one append-only, hash-chained row per security or
// admin action (lib/audit-catalog.ts lists them). Each row's hash covers its
// own fields and the previous row's hash, so editing, removing or
// reordering a row breaks every hash after it (verifyChain). A database
// trigger refuses updates and deletes (migration 0043). Each new row is also
// sent as the "audit.event" webhook, so a SIEM can take the stream, and
// GET /api/v1/audit-events serves it for a SIEM that pulls.

export type AuditActor =
  | { type: "user"; id: string; label: string }
  | { type: "api_key"; id: string; label: string }
  | { type: "system"; label: string };

export type AuditInput = {
  action: AuditAction;
  actor: AuditActor;
  target?: { type: string; id?: string | null; label?: string | null };
  meta?: Record<string, unknown>;
  ip?: string | null;
  userAgent?: string | null;
};

/** The event as the API, export and webhook show it. */
export function auditJson(e: AuditEvent) {
  return {
    id: e.id, seq: e.seq, at: e.at.toISOString(), action: e.action,
    actor: { type: e.actorType, id: e.actorId, label: e.actorLabel },
    target: e.targetType ? { type: e.targetType, id: e.targetId, label: e.targetLabel } : null,
    meta: e.meta, ip: e.ip, user_agent: e.userAgent, prev_hash: e.prevHash, hash: e.hash,
  };
}

/**
 * Append one event. Never throws: a failed write is logged as an error and
 * the action that caused it stands. Rows in one workspace are written one at
 * a time (an advisory lock), so the chain has no forks.
 */
export async function recordAudit(workspaceId: string, input: AuditInput): Promise<void> {
  try {
    const row = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"audit:" + workspaceId}, 0))`);
      const [last] = await tx.select({ seq: auditEvents.seq, hash: auditEvents.hash }).from(auditEvents)
        .where(eq(auditEvents.workspaceId, workspaceId)).orderBy(desc(auditEvents.seq)).limit(1);
      const base: Hashed = {
        seq: (last?.seq ?? 0) + 1,
        at: new Date(),
        action: input.action,
        actorType: input.actor.type,
        actorId: input.actor.type === "system" ? null : input.actor.id,
        actorLabel: input.actor.label.slice(0, 200),
        targetType: input.target?.type ?? null,
        targetId: input.target?.id ?? null,
        targetLabel: input.target?.label?.slice(0, 200) ?? null,
        meta: input.meta ?? {},
        ip: input.ip?.slice(0, 64) ?? null,
        userAgent: input.userAgent?.slice(0, 300) ?? null,
        prevHash: last?.hash ?? GENESIS,
      };
      const [r] = await tx.insert(auditEvents).values({ workspaceId, ...base, hash: hashEvent(base) }).returning();
      return r!;
    });
    const [ws] = await db.select({ slug: workspaces.slug }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    void emitEvent(workspaceId, { type: "audit.event", workspace: ws?.slug ?? "", at: row.at.toISOString(), audit: auditJson(row) }).catch(() => {});
  } catch (err) {
    log.error("audit write failed", { scope: "crumb/audit", workspaceId, action: input.action, err });
  }
}

export type ChainCheck = { ok: true; count: number } | { ok: false; count: number; brokenAt: number; reason: "hash" | "link" | "gap" };

/** Recompute every hash in order. Reports the first row that doesn't match. */
export async function verifyChain(workspaceId: string): Promise<ChainCheck> {
  let prev = GENESIS;
  let expectSeq = 1;
  let count = 0;
  for (let after = 0; ; ) {
    const rows = await db.select().from(auditEvents)
      .where(and(eq(auditEvents.workspaceId, workspaceId), gt(auditEvents.seq, after)))
      .orderBy(asc(auditEvents.seq)).limit(1000);
    for (const r of rows) {
      if (r.seq !== expectSeq) return { ok: false, count, brokenAt: expectSeq, reason: "gap" };
      if (r.prevHash !== prev) return { ok: false, count, brokenAt: r.seq, reason: "link" };
      if (hashEvent(r) !== r.hash) return { ok: false, count, brokenAt: r.seq, reason: "hash" };
      prev = r.hash; expectSeq++; count++;
    }
    if (rows.length < 1000) break;
    after = rows[rows.length - 1]!.seq;
  }
  return { ok: true, count };
}

/** A page of events, newest first, or (afterSeq) oldest first from a cursor. */
export async function listAudit(workspaceId: string, opts: { beforeSeq?: number; afterSeq?: number; limit: number; action?: string | null }) {
  const where = [eq(auditEvents.workspaceId, workspaceId)];
  // Past the largest number the column holds, Postgres refuses the query.
  const seq = (n: number) => Math.min(Math.trunc(n), 2 ** 31 - 1);
  if (opts.beforeSeq) where.push(lt(auditEvents.seq, seq(opts.beforeSeq)));
  if (opts.afterSeq !== undefined) where.push(gt(auditEvents.seq, seq(opts.afterSeq)));
  if (opts.action) where.push(eq(auditEvents.action, opts.action));
  return db.select().from(auditEvents).where(and(...where))
    .orderBy(opts.afterSeq !== undefined ? asc(auditEvents.seq) : desc(auditEvents.seq)).limit(opts.limit);
}
