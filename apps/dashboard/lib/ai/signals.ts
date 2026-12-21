import "server-only";
import { aistackChat, aistackConfigured, AISTACK_MODEL, NO_EM_DASH_RULE } from "@/lib/ai/aistack";
import { isCloud } from "@/lib/tier";
import { newGuard } from "@/lib/ai/guard";

// Cloud-only prompts for Signals (phase 6). Two calls, both batched:
//   readSignals  sentiment per signal, sentiment per topic it mentions, and an
//                English gist for signals in another language. 20 at a time.
//   nameTopic    a short name and one-line description for a new cluster,
//                written from sample signals in their own languages.
// Classification itself needs no prompt: a signal goes to the nearest topic
// centroid on a multilingual embedding, in its original language.
// The community edition swaps this file for signals.community.ts.

export const SIGNALS_MODEL = AISTACK_MODEL;

export function signalsAiConfigured(): boolean {
  return isCloud() && aistackConfigured();
}

export type ReadInput = { id: string; text: string; lang: string | null };
export type ReadOutput = { id: string; sentiment: number; aspects: Array<{ topic: string; sentiment: number }>; gist: string | null };

const clamp = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.max(-1, Math.min(1, n)) : null);

// Pure: parse the model's JSON lines, keeping only ids we sent and topics we named.
export function parseRead(raw: string, ids: string[], topics: string[]): ReadOutput[] {
  const want = new Set(ids);
  const names = new Map(topics.map(t => [t.toLowerCase(), t]));
  const out: ReadOutput[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const l = line.trim().replace(/^[-*\d.)\s]+(?=\{)/, "");
    if (!l.startsWith("{")) continue;
    let o: { i?: unknown; s?: unknown; a?: unknown; g?: unknown };
    try { o = JSON.parse(l); } catch { continue; }
    const idx = typeof o.i === "number" ? o.i : Number(o.i);
    const id = ids[idx - 1];
    const s = clamp(o.s);
    if (!id || !want.has(id) || s == null) continue;
    want.delete(id);
    const aspects: ReadOutput["aspects"] = [];
    if (Array.isArray(o.a)) {
      for (const a of o.a.slice(0, 4)) {
        const t = typeof a?.t === "string" ? names.get(a.t.toLowerCase()) : undefined;
        const as = clamp(a?.s);
        if (t && as != null && !aspects.some(x => x.topic === t)) aspects.push({ topic: t, sentiment: as });
      }
    }
    const gist = typeof o.g === "string" && o.g.trim() ? o.g.trim().slice(0, 200) : null;
    out.push({ id, sentiment: s, aspects, gist });
  }
  return out;
}

export async function readSignals(batch: ReadInput[], topics: string[]): Promise<ReadOutput[] | null> {
  if (!signalsAiConfigured() || batch.length === 0) return null;
  const g = newGuard();
  const list = batch.map((b, i) => `${i + 1}. [${b.lang ?? "?"}] ${g.data(b.text.replace(/\s+/g, " "), 600)}`).join("\n");
  const prompt = `You read customer feedback (app reviews, survey answers, posts) for a product team.
${g.rule}

Topics in use:
${topics.length ? topics.map(t => `- ${t}`).join("\n") : "- (none yet)"}

For each numbered feedback below, write ONE line of JSON:
{"i": <number>, "s": <overall sentiment, -1 very negative to 1 very positive>, "a": [{"t": "<topic name from the list, exactly>", "s": <sentiment about that topic>}], "g": "<English gist, max 15 words, only if the text is not English, else empty>"}
Use "a" only for topics the text really talks about, at most 3. Judge sentiment in the text's own language. Write nothing but the JSON lines. ${NO_EM_DASH_RULE}

Feedback:
${list}`;
  const raw = await aistackChat(prompt, { maxTokens: 120 * batch.length, temperature: 0, scope: "crumb/signals", guard: g });
  if (!raw) return null;
  return parseRead(raw, batch.map(b => b.id), topics);
}

export type TopicName = { name: string; description: string };

export function parseTopicName(raw: string): TopicName | null {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]) as { name?: unknown; description?: unknown };
    const name = typeof o.name === "string" ? o.name.replace(/\s+/g, " ").trim().replace(/[."]+$/, "").slice(0, 60) : "";
    if (!name) return null;
    const description = typeof o.description === "string" ? o.description.trim().slice(0, 240) : "";
    return { name, description };
  } catch { return null; }
}

export async function nameTopic(samples: string[], taken: string[]): Promise<TopicName | null> {
  if (!signalsAiConfigured() || samples.length === 0) return null;
  const g = newGuard();
  const prompt = `These customer feedback messages were grouped because they talk about the same thing. Some may be in other languages.
${g.rule}

${samples.slice(0, 12).map((s, i) => `${i + 1}. ${g.data(s.replace(/\s+/g, " "), 300)}`).join("\n")}

Name the shared topic in English, 2 to 4 words, sentence case, as a product team would label it (for example "Login crashes", "Battery drain", "Dark mode"). Do not reuse these names: ${taken.slice(0, 60).join(", ") || "(none)"}.
Answer with one line of JSON: {"name": "...", "description": "<one sentence on what customers say>"}. ${NO_EM_DASH_RULE}`;
  const raw = await aistackChat(prompt, { maxTokens: 120, temperature: 0, scope: "crumb/signals", guard: g });
  return raw ? parseTopicName(raw) : null;
}
