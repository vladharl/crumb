import "server-only";
import { headers } from "next/headers";
import { callerIpFromHeaders } from "./rate-limit";
import { recordAudit, type AuditInput } from "./audit";

/**
 * Record an action a signed-in teammate took in a server action or route:
 * the actor is the person, and the IP and browser come from the request.
 */
export async function auditAs(
  workspaceId: string,
  user: { id: string; name: string; email?: string | null },
  input: Omit<AuditInput, "actor" | "ip" | "userAgent">,
): Promise<void> {
  let ip: string | null = null;
  let userAgent: string | null = null;
  try {
    const h = await headers();
    ip = callerIpFromHeaders(h) || null;
    userAgent = h.get("user-agent");
  } catch { /* outside a request: no headers */ }
  await recordAudit(workspaceId, { ...input, actor: { type: "user", id: user.id, label: user.email ? `${user.name} <${user.email}>` : user.name }, ip, userAgent });
}
