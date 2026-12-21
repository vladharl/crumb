import "server-only";
import { isCloud } from "@/lib/tier";
import { aistackChat, aistackConfigured } from "@/lib/ai/aistack";
import { buildAgentPrompt, parseDecision, type AgentDecision, type TurnInput } from "@/lib/line/protocol";

// Crumb Line's agent: one model call per customer message, one JSON decision
// back (lib/line/protocol.ts builds the prompt and checks the answer). Cloud
// only; swapped for line.community.ts on self-host.

export function lineAgentConfigured(): boolean {
  return isCloud() && aistackConfigured();
}

export async function decideTurn(input: TurnInput): Promise<AgentDecision | null> {
  if (!aistackConfigured()) return null;
  const text = await aistackChat(buildAgentPrompt(input), { maxTokens: 700, temperature: 0.3, scope: "crumb/line" });
  return parseDecision(text, input);
}
