import "server-only";
import { aistackChat, aistackConfigured, NO_EM_DASH_RULE } from "@/lib/ai/aistack";
import { newGuard } from "@/lib/ai/guard";
import { parseVoiceDraft, readable, type VoiceDraft } from "@/lib/voice-ticket";

// Fills in the feedback form from the words of one voice note. The prompt
// holds that recording's words and nothing else: no other request, customer or
// account. Cloud only (voice-ticket.community.ts).

const MAX_CHARS = 6000;

export async function draftFromVoice(transcript: string): Promise<VoiceDraft | null> {
  if (!aistackConfigured() || !transcript.trim() || !readable(transcript)) return null;
  const g = newGuard();
  const said = transcript.slice(0, MAX_CHARS);
  const prompt = `A customer recorded a voice note to give feedback on a product. Below is what a speech recognizer heard. Fill in the feedback form for them. They check it and send it in their own name.
${g.rule}

Voice note:
${g.data(said)}

Respond with a single line of JSON only, no prose and no code fences. Schema:
{"lang":"<ISO 639-1 code of the language they spoke>","type":"bug|idea|question","title":"...","summary":"...","steps":["..."],"actual":"...","expected":"...","goal":"...","impact":"...","also":["..."]}

Rules:
- Write every field in the language the customer spoke, in plain words, as the customer would write it. Say "I" or "we", never "the customer" or "the user".
- Use only what they said. If they didn't say something, leave it "" or []. Never guess a cause, a step, a device, a number or an expected result. Most notes leave several fields empty.
- If they gave no feedback on the product, use their own words as the title and the summary.
- type: bug (something is broken or wrong), idea (they want something new or different), question (they only want to know something). If they say more than one, take the first.
- title: the main point in at most 10 words. No final period.
- summary: one or two sentences with the main point, without filler words.
- steps: only for a bug, what they did before it went wrong, in order. actual: what goes wrong. expected: what they said should happen instead.
- goal: what they are trying to get done, if they said so. impact: what it costs them or how often it happens, if they said so.
- Keep amounts as they said them: one stays one. Don't repeat the summary in another field.
- also: other, separate requests in the same recording, one short line each. Usually [].
- If they corrected themselves, use the correction.
- ${NO_EM_DASH_RULE}`;
  const raw = await aistackChat(prompt, { maxTokens: 1024, temperature: 0.1, scope: "crumb/ai/voice", guard: g });
  return parseVoiceDraft(raw, said);
}
