import "server-only";
import type { AgentDecision, TurnInput } from "@/lib/line/protocol";

// Community-edition stub for lib/ai/line.ts. Crumb Line's agent is Cloud-only,
// so on self-host it is never configured and decides nothing.

export function lineAgentConfigured(): boolean {
  return false;
}

export async function decideTurn(_input: TurnInput): Promise<AgentDecision | null> {
  return null;
}
