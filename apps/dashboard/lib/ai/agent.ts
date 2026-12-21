import "server-only";
import { isCloud } from "@/lib/tier";
import { AISTACK_MODEL, aistackChat, aistackConfigured } from "@/lib/ai/aistack";
import type { Guard } from "@/lib/ai/guard";

// The background reviewer's model calls (lib/agent). Cloud only: the
// community build swaps this file for lib/ai/agent.community.ts. Prompts and
// parsing live in lib/agent/checks.ts; this only sends them.

export const AGENT_MODEL = AISTACK_MODEL;

export function agentAiConfigured(): boolean {
  return isCloud() && aistackConfigured();
}

/** One short call, checked against the guard its prompt was built with. null when the model gave no answer. */
export async function agentAsk(prompt: string, g: Guard, maxTokens: number, scope: string): Promise<string | null> {
  if (!agentAiConfigured()) return null;
  return aistackChat(prompt, { maxTokens, temperature: 0, scope: `crumb/agent/${scope}`, guard: g });
}
