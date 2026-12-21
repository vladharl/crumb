import "server-only";

// Community-edition stub for lib/ai/transcribe.ts: transcription is Cloud-only.
// Voice notes still arrive, with their audio and no transcript.

export function transcribeConfigured(): boolean {
  return false;
}

export async function transcribeAudio(_audio: Buffer, _contentType: string, _filename: string): Promise<string | null> {
  return null;
}
