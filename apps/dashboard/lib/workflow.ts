import { REASON_REQUIRED } from "@crumb/ui";
import type { WorkflowConfig } from "@crumb/db";

// Decision log rules. No "server-only": the thread, the inbox and the row menu
// ask the same question the status pipeline answers.

// Accepted, parked or declined: the moves the decision log records.
export const DECISION_STATUSES: ReadonlySet<string> = new Set(["planned", "deferred", "declined"]);

export const decisionLogOn = (w: WorkflowConfig | null | undefined): boolean => !!w?.requireDecision;

/** Whether moving to `status` needs a reason under this workspace's rules. */
export function needsReason(status: string, decisionLog: boolean): boolean {
  return REASON_REQUIRED.has(status) || (decisionLog && DECISION_STATUSES.has(status));
}

/** Whether moving to `status` records a decision owner. */
export function needsOwner(status: string, decisionLog: boolean): boolean {
  return decisionLog && DECISION_STATUSES.has(status);
}

export const REASON_PLANNED = "e.g. Top ask from enterprise renewals this quarter. Fits the Q2 reporting work.";
