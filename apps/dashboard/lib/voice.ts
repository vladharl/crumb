import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { db, items, replies, attachments, workspaces } from "@crumb/db";
import { getBytes } from "@/lib/storage";
import { transcribeAudio, transcribeConfigured } from "@/lib/ai/transcribe";
import { withAiBudget } from "@/lib/ai/run";
import { aiAllowedFor, redactFor } from "@/lib/privacy/policy";
import { log } from "@/lib/log";

// Voice notes from the mobile SDKs: the customer records audio, the SDK
// uploads it and files a request titled "Voice note" with the audio attached.
// When transcription is set up (Cloud, AI on), the transcript becomes the
// first message and the title. The audio always stays on the thread.
//
// Not transcribed: workspaces with health information redaction on (the
// audio can't be redacted, so it never goes to a model), AI off for this
// source, or over the AI allowance.

export const VOICE_TITLE = "Voice note";
export const AUDIO_TYPE = /^audio\//i;

// "Voice note" → the first sentence of what they said, cut at a word, ≤ 80.
export function titleFromTranscript(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  const sentence = t.match(/^.{12,}?[.!?](\s|$)/)?.[0]?.trim() ?? t;
  if (sentence.length <= 80) return sentence;
  const cut = sentence.slice(0, 80);
  const space = cut.lastIndexOf(" ");
  return `${(space > 40 ? cut.slice(0, space) : cut).replace(/[,;:]$/, "")}…`;
}

export type VoiceResult = "transcribed" | "not_configured" | "not_allowed" | "phi" | "no_audio" | "empty" | "failed";

export async function transcribeVoiceNote(itemId: string): Promise<VoiceResult> {
  if (!transcribeConfigured()) return "not_configured";
  const [row] = await db
    .select({ item: items, ws: workspaces })
    .from(items)
    .innerJoin(workspaces, eq(workspaces.id, items.workspaceId))
    .where(eq(items.id, itemId))
    .limit(1);
  if (!row) return "no_audio";
  const { item, ws } = row;
  if ((ws.redactKinds ?? []).includes("phi")) return "phi";
  if (!aiAllowedFor(ws, item.source)) return "not_allowed";

  const [first] = await db
    .select({ id: replies.id, body: replies.body })
    .from(replies)
    .where(eq(replies.itemId, itemId))
    .orderBy(asc(replies.createdAt))
    .limit(1);
  if (!first) return "no_audio";
  const files = await db
    .select({ id: attachments.id, contentType: attachments.contentType, filename: attachments.filename, storageKey: attachments.storageKey })
    .from(attachments)
    .where(eq(attachments.replyId, first.id));
  const audio = files.find(f => AUDIO_TYPE.test(f.contentType));
  if (!audio) return "no_audio";

  try {
    const bytes = await getBytes(audio.storageKey);
    if (!bytes) return "no_audio";
    const res = await withAiBudget(ws, () => transcribeAudio(bytes, audio.contentType, audio.filename));
    if (!res.ok) return "not_allowed";
    if (!res.value) return "empty";
    // The same redaction as any text a customer types (cards, SSNs, …).
    const text = redactFor(ws, res.value).slice(0, 20_000);
    const body = first.body?.trim() ? `${first.body.trim()}\n\n${text}` : text;
    await db.update(replies).set({ body }).where(eq(replies.id, first.id));
    await db
      .update(items)
      .set({
        body,
        // Only replace the placeholder: a title the customer typed stays.
        ...(item.title === VOICE_TITLE ? { title: titleFromTranscript(text) } : {}),
        context: { ...(item.context ?? {}), voice: "transcribed" },
      })
      .where(and(eq(items.id, itemId), eq(items.workspaceId, ws.id)));
    return "transcribed";
  } catch (err) {
    log.error("voice note transcription failed", { scope: "crumb/voice", itemId, err: String(err) });
    return "failed";
  }
}
