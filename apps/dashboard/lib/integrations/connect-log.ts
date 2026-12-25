import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { auditEvents, db, workspaces } from "@crumb/db";
import { recordAudit } from "@/lib/audit";
import { auditAs } from "@/lib/audit-server";
import { sendConnectionFailure } from "@/lib/email";
import { log } from "@/lib/log";
import { checkRateLimit } from "@/lib/rate-limit";

// Every try to connect a tool leaves a trace: one log line, and one row in the
// workspace's security log. The row is there because container logs go away
// with the container at each release. A "started" row with no "connected" or
// "failed" after it means the tool showed its own error page and never sent
// the admin back (reportUnfinished finds those). Each failure is also emailed
// to the operator (CRUMB_OPS_EMAIL), as nobody reads the log all day.

/**
 * What the provider said, short and safe to keep. Anything as long as a token
 * or code is dropped, as some providers repeat the request in their answer.
 */
export function safeDetail(err: unknown): string | undefined {
  if (err == null) return undefined;
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/[^\s"'&=:,{}()<>]{24,}/g, m => (/^[a-z]+(_[a-z]+)+$/.test(m) ? m : "[hidden]")).slice(0, 200) || undefined;
}

/** The admin leaves for the tool's own page. Awaited, as a redirect follows. */
export async function connectStarted(workspaceId: string, user: Parameters<typeof auditAs>[1], tool: string): Promise<void> {
  log.info("connection started", { scope: "crumb/connect", tool, workspaceId });
  await auditAs(workspaceId, user, { action: "integration.connect_started", target: { type: "integration", label: tool } });
}

/** Never throws and never blocks. `code` is the reason the admin sees. */
export function connectFailed(tool: string, code: string, o: { workspaceId?: string; err?: unknown } = {}): void {
  const reason = code.slice(0, 80);
  const detail = safeDetail(o.err);
  log.warn("connection failed", { scope: "crumb/connect", tool, reason, workspaceId: o.workspaceId, detail });
  if (o.workspaceId) {
    void recordAudit(o.workspaceId, {
      action: "integration.connect_failed",
      actor: { type: "system", label: "Crumb" },
      target: { type: "integration", label: tool },
      meta: { reason, ...(detail ? { detail } : {}) },
    });
    void emailOperator("connect", tool, reason, o.workspaceId, detail);
  }
}

/**
 * A tool that was connected stopped sending data. The caller logs it and keeps
 * the state its card shows, so this only tells the operator.
 */
export function syncFailed(tool: string, reason: string, workspaceId: string, err?: unknown): void {
  void emailOperator("sync", tool, reason, workspaceId, safeDetail(err));
}

// One email a day for the same failure, and at most 10 a day per workspace.
// ponytail: counted in this process, so a release starts the count again.
const DAY = 86_400;
async function emailOperator(kind: "connect" | "sync", tool: string, reason: string, workspaceId: string, detail?: string): Promise<void> {
  const to = process.env.CRUMB_OPS_EMAIL?.trim();
  if (!to) return;
  if (!checkRateLimit(`ops-connect:${workspaceId}:${kind}:${tool}:${reason}`, { capacity: 1, refillPerSec: 1 / DAY }).ok) return;
  if (!checkRateLimit(`ops-connect:${workspaceId}`, { capacity: 10, refillPerSec: 10 / DAY }).ok) return;
  try {
    const [ws] = await db.select({ name: workspaces.name, slug: workspaces.slug }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    if (ws) await sendConnectionFailure({ to, workspaceName: ws.name, slug: ws.slug, kind, tool, reason, detail });
  } catch (err) {
    log.error("connection failure email not sent", { scope: "crumb/connect", tool, reason, workspaceId, err });
  }
}

/**
 * Tries from the last day that began over 20 minutes ago (a sign-in link lasts
 * 10) and have no later row for the same tool. Each is recorded as failed, so
 * the next run doesn't find it again. Run by the feedback-sync cron.
 */
export async function reportUnfinished(): Promise<number> {
  const rows = await db.select({ workspaceId: auditEvents.workspaceId, tool: auditEvents.targetLabel }).from(auditEvents).where(and(
    eq(auditEvents.action, "integration.connect_started"),
    sql`${auditEvents.at} between now() - interval '1 day' and now() - interval '20 minutes'`,
    sql`not exists (
      select 1 from audit_events later
      where later.workspace_id = "audit_events"."workspace_id" and later.seq > "audit_events"."seq"
        and later.target_label = "audit_events"."target_label"
        and later.action in ('integration.connect_started', 'integration.connected', 'integration.connect_failed')
    )`,
  ));
  for (const r of rows) connectFailed(r.tool ?? "unknown", "never_came_back", { workspaceId: r.workspaceId });
  return rows.length;
}

export function connectSucceeded(tool: string, result: string, workspaceId: string): void {
  log.info("connection finished", { scope: "crumb/connect", tool, result, workspaceId });
  void recordAudit(workspaceId, {
    action: "integration.connected",
    actor: { type: "system", label: "Crumb" },
    target: { type: "integration", label: tool },
    meta: { result },
  });
}
