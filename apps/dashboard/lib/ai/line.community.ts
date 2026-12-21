import "server-only";
import type { TurnInput } from "@/lib/line/protocol";
import type { Turn } from "@/lib/line/turn";

// Community-edition stub for lib/ai/line.ts. Crumb Line's agent is Cloud-only,
// so on self-host it is never configured and decides nothing.

export function lineAgentConfigured(): boolean {
  return false;
}

export async function decideTurn(_input: TurnInput): Promise<Turn | null> {
  return null;
}
