import "server-only";
import { isCloud } from "@/lib/tier";
import { aistackChat, aistackConfigured } from "@/lib/ai/aistack";
import type { TurnInput } from "@/lib/line/protocol";
import { runTurn, type Turn } from "@/lib/line/turn";

// Crumb Line's agent: a model call for the decision and the reply, then a
// second, strict call that checks the reply before it is sent
// (lib/line/turn.ts). Cloud only; swapped for line.community.ts on self-host.

export function lineAgentConfigured(): boolean {
  return isCloud() && aistackConfigured();
}

export async function decideTurn(input: TurnInput): Promise<Turn | null> {
  if (!aistackConfigured()) return null;
  return runTurn(input, (prompt, o) => aistackChat(prompt, { maxTokens: o.maxTokens, temperature: o.temperature, scope: "crumb/line" }));
}
