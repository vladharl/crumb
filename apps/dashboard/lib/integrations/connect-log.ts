import "server-only";
import { recordAudit } from "@/lib/audit";
import { auditAs } from "@/lib/audit-server";
import { log } from "@/lib/log";

// Every try to connect a tool leaves a trace: one log line, and one row in the
// workspace's security log. The row is there because container logs go away
// with the container at each release. A "started" row with no "connected" or
// "failed" after it means the tool showed its own error page and never sent
// the admin back.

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
  }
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
