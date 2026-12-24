import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { db, items, replies, attachments, workspaces, type Workspace } from "@crumb/db";
import { getBytes } from "@/lib/storage";
import { transcribeAudio, transcribeConfigured } from "@/lib/ai/transcribe";
import { draftFromVoice } from "@/lib/ai/voice-ticket";
import { withAiBudget } from "@/lib/ai/run";
import { addVoiceCredit } from "@/lib/usage";
import { aiAllowedFor, redactFor } from "@/lib/privacy/policy";
import { autoTriage } from "@/lib/items/create";
import { WIDGET_SOURCE } from "@/lib/feedback/source";
import { plainDraft, type VoiceDraft } from "@/lib/voice-ticket";
import { log } from "@/lib/log";

// Voice notes. The customer talks, Crumb fills in the form (type, title,
// details), and they check it and send it: draftVoiceNote, for
// POST /api/v1/voice-drafts. Nothing is stored until they send.
//
// A note that arrives with only its audio (recorded offline, or by an older
// app) is transcribed after it is filed: transcribeVoiceNote.
//
// Never listened to: workspaces with health information redaction on (the
// audio can't be redacted, so it never goes to a model), AI off for this
// source, or over the AI allowance.

export const VOICE_TITLE = "Voice note";
export const AUDIO_TYPE = /^audio\//i;
const MAX_TEXT = 9_000;

/** Whether Crumb can turn a recording into a draft here. The form offers a microphone only then. */
export function voiceOn(ws: Workspace, source: string | null = WIDGET_SOURCE): boolean {
  return transcribeConfigured() && !(ws.redactKinds ?? []).includes("phi") && aiAllowedFor(ws, source);
}

export type DraftResult =
  | { ok: true; draft: VoiceDraft }
  | { ok: false; error: "voice_unavailable" | "no_speech" | "voice_failed" };

/** One recording to a filled-in form. One AI action, the request it becomes included. */
export async function draftVoiceNote(ws: Workspace, bytes: Buffer, contentType: string, filename: string): Promise<DraftResult> {
  if (!voiceOn(ws)) return { ok: false, error: "voice_unavailable" };
  try {
    const res = await withAiBudget(ws, async () => {
      const heard = await transcribeAudio(bytes, contentType, filename);
      if (!heard) return null;
      // The same redaction as any text a customer types (cards, SSNs, …),
      // before the model reads it.
      const text = redactFor(ws, heard).slice(0, MAX_TEXT);
      return (await draftFromVoice(text)) ?? plainDraft(text);
    });
    if (!res.ok) return { ok: false, error: "voice_unavailable" };
    if (!res.value) return { ok: false, error: "no_speech" };
    await addVoiceCredit(ws.id);
    return { ok: true, draft: res.value };
  } catch (err) {
    log.error("voice draft failed", { scope: "crumb/voice", workspaceId: ws.id, err: String(err) });
    return { ok: false, error: "voice_failed" };
  }
}

export type VoiceResult = "transcribed" | "not_allowed" | "no_audio" | "empty" | "failed";

/** `readType`: the customer picked no type, so the recording decides. */
export async function transcribeVoiceNote(itemId: string, opts: { readType?: boolean } = {}): Promise<VoiceResult> {
  const [row] = await db
    .select({ item: items, ws: workspaces })
    .from(items)
    .innerJoin(workspaces, eq(workspaces.id, items.workspaceId))
    .where(eq(items.id, itemId))
    .limit(1);
  if (!row) return "no_audio";
  const { item, ws } = row;
  if (!voiceOn(ws, item.source)) return "not_allowed";

  const [first] = await db
    .select({ id: replies.id })
    .from(replies)
    .where(eq(replies.itemId, itemId))
    .orderBy(asc(replies.createdAt))
    .limit(1);
  if (!first) return "no_audio";
  const files = await db
    .select({ contentType: attachments.contentType, filename: attachments.filename, storageKey: attachments.storageKey })
    .from(attachments)
    .where(eq(attachments.replyId, first.id));
  const audio = files.find(f => AUDIO_TYPE.test(f.contentType));
  if (!audio) return "no_audio";

  try {
    const bytes = await getBytes(audio.storageKey);
    if (!bytes) return "no_audio";
    const res = await withAiBudget(ws, async () => {
      const heard = await transcribeAudio(bytes, audio.contentType, audio.filename);
      if (!heard) return null;
      const text = redactFor(ws, heard).slice(0, MAX_TEXT);
      return { text, draft: (await draftFromVoice(text)) ?? plainDraft(text) };
    }, { n: 0, need: 1 }); // counted when the request was filed
    if (!res.ok) return "not_allowed";
    if (!res.value) return "empty";
    // Nobody checked this one before it was filed, so the message is what they
    // said, word for word. Only a placeholder title is replaced.
    const { text, draft } = res.value;
    const title = item.title === VOICE_TITLE ? draft.title : item.title;
    const type = opts.readType && draft.type ? draft.type : item.type;
    await db.update(replies).set({ body: text }).where(eq(replies.id, first.id));
    await db
      .update(items)
      .set({ body: text, title, type, context: { ...(item.context ?? {}), voice: "transcribed" } })
      .where(and(eq(items.id, itemId), eq(items.workspaceId, ws.id)));
    // Crumb AI read "Voice note" when it was filed. Now it has words.
    await autoTriage(ws, itemId, title, text, type, true);
    return "transcribed";
  } catch (err) {
    log.error("voice note transcription failed", { scope: "crumb/voice", itemId, err: String(err) });
    return "failed";
  }
}
