// The security log's hash chain, pure so it is unit-tested (lib/audit.ts
// writes and checks it).
import { createHash } from "node:crypto";
import type { AuditEvent } from "@crumb/db";

export const GENESIS = "0".repeat(64);

/** JSON with object keys sorted at every depth, so the same data always hashes the same. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}

export type Hashed = Pick<AuditEvent, "seq" | "at" | "action" | "actorType" | "actorId" | "actorLabel" | "targetType" | "targetId" | "targetLabel" | "meta" | "ip" | "userAgent" | "prevHash">;

export function hashEvent(e: Hashed): string {
  const body = canonical({
    seq: e.seq, at: e.at.toISOString(), action: e.action,
    actor: [e.actorType, e.actorId, e.actorLabel], target: [e.targetType, e.targetId, e.targetLabel],
    meta: e.meta, ip: e.ip, ua: e.userAgent,
  });
  return createHash("sha256").update(`${e.prevHash}\n${body}`).digest("hex");
}

