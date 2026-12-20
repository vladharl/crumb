// Two-way ticket sync settings (workspaces.ticket_sync) with their defaults,
// and the suggested status mapping. Client-safe: no server imports.
import type { TicketSyncConfig } from "@crumb/db";

export type EvidenceField = "count" | "arr" | "accounts" | "quotes";
export const EVIDENCE_FIELDS: EvidenceField[] = ["count", "arr", "accounts", "quotes"];

export type ResolvedSyncConfig = {
  pushStatus: boolean;
  linear: Record<string, Record<string, string>>;
  jira: Record<string, Record<string, string>>;
  evidence: { enabled: boolean; fields: EvidenceField[] };
  autoShip: "off" | "tickets_done" | "release";
};

// Pushing status is off unless an admin turns it on: it moves other teams'
// tickets. Evidence is on with every field (Vlad, 2026-12-20): an admin can turn
// it off or trim the fields, since it puts account names and ARR in the tracker.
export function resolveSyncConfig(c: TicketSyncConfig | null | undefined): ResolvedSyncConfig {
  return {
    pushStatus: c?.pushStatus ?? false,
    linear: c?.linear ?? {},
    jira: c?.jira ?? {},
    evidence: {
      enabled: c?.evidence?.enabled ?? true,
      fields: (c?.evidence?.fields ?? EVIDENCE_FIELDS).filter(f => EVIDENCE_FIELDS.includes(f)),
    },
    autoShip: c?.autoShip ?? "off",
  };
}

// The Crumb statuses a mapping can push. Duplicate, Resolved and Set aside
// say nothing about engineering, so they never move a ticket.
export const PUSHED_STATUSES = ["review", "planned", "progress", "shipped", "declined"] as const;
export type PushedStatus = (typeof PUSHED_STATUSES)[number];

type Cat = "todo" | "doing" | "done" | "canceled";
const WANT: Record<PushedStatus, Cat> = {
  review: "todo", planned: "todo", progress: "doing", shipped: "done", declined: "canceled",
};

// A first mapping from the tracker's own categories: Planned to the first
// unstarted state, In progress to the first started one, Shipped to the
// first done one, Won't ship to the first canceled one (Linear only: Jira has
// no canceled category, so an admin picks one). In review stays unmapped: it
// is Crumb's triage step.
export function suggestMapping(states: Array<{ id: string; category: Cat | null }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const status of PUSHED_STATUSES) {
    if (status === "review") continue;
    const want = WANT[status];
    const hit = states.find(s => s.category === want);
    if (hit) out[status] = hit.id;
  }
  return out;
}
