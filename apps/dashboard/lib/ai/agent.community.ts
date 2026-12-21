import "server-only";
import type { Guard } from "@/lib/ai/guard";

// Community-edition stub for lib/ai/agent.ts. The background reviewer is
// Cloud-only, so on self-host it is never configured and asks nothing.

export const AGENT_MODEL = "none";

export function agentAiConfigured(): boolean {
  return false;
}

export async function agentAsk(_prompt: string, _guard: Guard, _maxTokens: number, _scope: string): Promise<string | null> {
  return null;
}
