import "server-only";
import { isCloud } from "@/lib/tier";
import { aistackChat, aistackConfigured, chatEndpoints } from "@/lib/ai/aistack";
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
  return runTurn(input, (prompt, o) => aistackChat(prompt, {
    maxTokens: o.maxTokens, temperature: o.temperature, scope: "crumb/line", guard: "self",
    ...(o.role === "check" ? { endpoints: checkerEndpoints() } : {}),
  }));
}

// CRUMB_LINE_CHECKER=fallback: the reply check and safety reading go to the
// AISTACK_FALLBACK_* server (a bigger model) first, then the primary if it is
// down. Unset or "primary": the same order as every other AI call.
function checkerEndpoints() {
  const all = chatEndpoints();
  if (process.env.CRUMB_LINE_CHECKER?.trim() !== "fallback") return all;
  return [...all.filter(e => e.name === "fallback"), ...all.filter(e => e.name !== "fallback")];
}
