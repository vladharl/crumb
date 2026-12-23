import type { PageLog } from "@crumb/db";

// An uncaught error, a console.error, or a request that failed (0 = no answer).
export function isLogError(l: Pick<PageLog, "kind" | "level" | "status">): boolean {
  return l.kind === "error" || l.level === "error" || (l.status !== undefined && (l.status === 0 || l.status >= 400));
}
