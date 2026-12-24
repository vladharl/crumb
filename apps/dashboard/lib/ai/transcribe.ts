import "server-only";
import { inAiLine } from "@/lib/ai/aistack";

// Speech to text for voice notes (Cloud only). Any OpenAI-compatible
// /audio/transcriptions endpoint: whisper.cpp's server, faster-whisper-server,
// or a hosted one. Set CRUMB_TRANSCRIBE_URL to its base (…/v1); without it,
// voice notes keep their audio and get no transcript.

const TIMEOUT_MS = 60_000;

export function transcribeConfigured(): boolean {
  return !!process.env.CRUMB_TRANSCRIBE_URL?.trim();
}

export async function transcribeAudio(audio: Buffer, contentType: string, filename: string): Promise<string | null> {
  const base = process.env.CRUMB_TRANSCRIBE_URL?.trim().replace(/\/+$/, "");
  if (!base) return null;
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(audio)], { type: contentType }), filename);
  form.append("model", process.env.CRUMB_TRANSCRIBE_MODEL?.trim() || "whisper-1");
  form.append("response_format", "json");
  const key = process.env.CRUMB_TRANSCRIBE_KEY?.trim();
  // The timeout starts at the front of the line, not while waiting in it.
  const res = await inAiLine(() => fetch(`${base}/audio/transcriptions`, {
    method: "POST",
    headers: key ? { Authorization: `Bearer ${key}` } : {},
    body: form,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }));
  if (!res.ok) throw new Error(`transcribe_failed: ${res.status}`);
  const j = (await res.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof j?.text === "string" ? j.text.replace(/\s+/g, " ").trim() : "";
  return text || null;
}
