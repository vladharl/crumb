import type { AgentConfig } from "@crumb/db";

export type ProposalKind = "place" | "merge" | "vote" | "handoff";
export const PROPOSAL_KINDS: readonly ProposalKind[] = ["place", "merge", "vote", "handoff"];

// Settings for the background reviewer (workspaces.agent). No "server-only":
// the Settings page reads the same shape. null means the defaults: on, every
// check, suggest only.

export type AgentSettings = { on: boolean; checks: Set<ProposalKind> };

export function readAgent(c: AgentConfig | null | undefined): AgentSettings {
  const off = new Set(c?.off ?? []);
  return {
    on: (c?.mode ?? "suggest") !== "off",
    checks: new Set(PROPOSAL_KINDS.filter((k) => !off.has(k))),
  };
}

export function writeAgent(s: { on: boolean; checks: Iterable<string> }): AgentConfig {
  const on = new Set(s.checks);
  return { mode: s.on ? "suggest" : "off", off: PROPOSAL_KINDS.filter((k) => !on.has(k)) };
}

export const CHECK_LABELS: Record<ProposalKind, string> = {
  place: "Put new requests on the product map",
  merge: "Find duplicate requests",
  vote: "Add chat requests to a roadmap entry",
  handoff: "Catch chats that needed a person",
};
