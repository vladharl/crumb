import "server-only";
import type { VoiceDraft } from "@/lib/voice-ticket";

// Community-edition stub for lib/ai/voice-ticket.ts: Cloud only.
export async function draftFromVoice(_transcript: string): Promise<VoiceDraft | null> {
  return null;
}
