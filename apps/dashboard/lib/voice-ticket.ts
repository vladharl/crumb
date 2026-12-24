import { parseJsonLine } from "@/lib/ai/run";
import { steersModel } from "@/lib/flow/decide";

// A voice note as a filled-in feedback form: what the model may answer, and the
// text the customer then reads, edits and sends. No model and no DB, so it is
// unit-tested and scripts/voice-eval.mts runs the same code.

export type VoiceDraft = {
  // null: the words don't say. The customer picks.
  type: "bug" | "idea" | "question" | null;
  title: string;
  body: string;
};

const TYPES = ["bug", "idea", "question"] as const;
const MAX = { title: 100, line: 500, step: 240, steps: 8, also: 3 };

// Headings in the customer's language, since it is their text.
type Labels = { steps: string; actual: string; expected: string; goal: string; impact: string; also: string };
const EN: Labels = { steps: "Steps", actual: "What happens", expected: "What should happen", goal: "What I want to do", impact: "Impact", also: "Also" };
const LABELS: Record<string, Labels> = {
  en: EN,
  es: { steps: "Pasos", actual: "Qué pasa", expected: "Qué debería pasar", goal: "Qué quiero hacer", impact: "Impacto", also: "Además" },
  fr: { steps: "Étapes", actual: "Ce qui se passe", expected: "Ce qui devrait se passer", goal: "Ce que je veux faire", impact: "Impact", also: "Aussi" },
  de: { steps: "Schritte", actual: "Was passiert", expected: "Was passieren sollte", goal: "Was ich tun möchte", impact: "Auswirkung", also: "Außerdem" },
  pt: { steps: "Passos", actual: "O que acontece", expected: "O que deveria acontecer", goal: "O que quero fazer", impact: "Impacto", also: "Além disso" },
  ja: { steps: "手順", actual: "起きていること", expected: "期待する動作", goal: "やりたいこと", impact: "影響", also: "その他" },
  zh: { steps: "步骤", actual: "实际情况", expected: "预期情况", goal: "我想做的事", impact: "影响", also: "另外" },
};

// The first sentence of what they said, cut at a word, ≤ 80.
export function titleFromTranscript(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  const sentence = t.match(/^.{12,}?[.!?](\s|$)/)?.[0]?.trim() ?? t;
  if (sentence.length <= 80) return sentence;
  const cut = sentence.slice(0, 80);
  const space = cut.lastIndexOf(" ");
  return `${(space > 40 ? cut.slice(0, space) : cut).replace(/[,;:]$/, "")}…`;
}

/** Their words as they are: no model, or an answer we can't use. */
export const plainDraft = (transcript: string): VoiceDraft => ({ type: null, title: titleFromTranscript(transcript), body: transcript.trim() });

/** Words aimed at the model instead of the team never get written up by it. */
export const readable = (transcript: string): boolean => !steersModel(transcript);

// Digits the customer never said were made up. "two" can come back as 2, so
// small counts pass.
const digits = (s: string) => s.replace(/(\d)[,. ](?=\d)/g, "$1");
const inventsNumber = (line: string, said: string) =>
  (digits(line).match(/\d+/g) ?? []).some(n => Number(n) > 12 && !digits(said).includes(n));

// The words of a line, to compare two texts across endings and languages: the
// first four letters of each longer word, or pairs of characters in Japanese
// and Chinese.
function terms(s: string): Set<string> {
  const t = s.normalize("NFKC").toLowerCase();
  const out = new Set((t.normalize("NFD").replace(/\p{M}/gu, "").match(/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]{4,}/gu) ?? []).map(w => w.slice(0, 4)));
  for (const run of t.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{2,}/gu) ?? [])
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  return out;
}
/** How much of `line` is in `text`, 0 to 1. A line with no words to compare counts as all of it. */
export function overlap(line: string, text: string): number {
  const a = terms(line), b = terms(text);
  return a.size === 0 ? 1 : [...a].filter(w => b.has(w)).length / a.size;
}
// Asked for an empty field, a model sometimes writes a likely one instead. A
// main point under MIN_MAIN is about something else than the recording, and
// then the form gets their own words. A part over SAME says nothing new.
const SHORT = 280, MIN_MAIN = 0.25, MIN_PART = 0.3, SAME = 0.8;

export function parseVoiceDraft(raw: string | null | undefined, transcript: string): VoiceDraft | null {
  const j = parseJsonLine<Record<string, unknown>>(raw);
  if (!j) return null;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const line = (v: unknown, max = MAX.line): string => {
    if (typeof v !== "string") return "";
    const t = v.replace(/\s+/g, " ").trim().slice(0, max).trim();
    // Models write "not mentioned" where they were told to leave it empty.
    if (/^(n\/?a|none|null|unknown|unclear|unspecified|not (mentioned|said|stated|specified|provided|given))\b/i.test(t)) return "";
    return inventsNumber(t, transcript) || overlap(t, transcript) < MIN_PART ? "" : t;
  };
  const list = (v: unknown, n: number) =>
    (Array.isArray(v) ? v : []).map(x => line(x, MAX.step).replace(/^(\d+[.)]|[-*•])\s+/, "")).filter(Boolean).slice(0, n);

  // Asked to leave out what wasn't said, a model can leave out the main point
  // of a short note. The note is its own summary then, and the type stays.
  const given = `${text(j.title)} ${text(j.summary)}`;
  if (overlap(given, transcript) < MIN_MAIN) return null;
  const summary = line(j.summary) || (transcript.length <= SHORT ? transcript.trim() : "");
  if (!summary) return null;
  const title = line(j.title, MAX.title).replace(/[.\s]+$/, "") || titleFromTranscript(transcript);
  const type = TYPES.find(t => t === j.type) ?? null;
  const L = LABELS[typeof j.lang === "string" ? j.lang.slice(0, 2).toLowerCase() : "en"] ?? EN;
  const bug = type === "bug";
  // One step is the summary again.
  const listed = bug ? list(j.steps, MAX.steps) : [];
  const steps = listed.length > 1 ? listed : [];
  // The same thing under two headings reads like a form nobody checked.
  let seen = `${title} ${summary}`;
  const part = (label: string, v: unknown): string => {
    const t = line(v);
    if (!t || overlap(t, seen) >= SAME) return "";
    seen += ` ${t}`;
    return `${label}: ${t}`;
  };
  const rest = [
    bug ? part(L.actual, j.actual) : "",
    bug ? part(L.expected, j.expected) : "",
    part(L.goal, j.goal),
    part(L.impact, j.impact),
  ].filter(Boolean);
  const also = list(j.also, MAX.also).filter(s => overlap(s, seen) < SAME);
  const body = [
    summary,
    steps.length ? `${L.steps}:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}` : "",
    rest.join("\n"),
    also.length ? `${L.also}:\n${also.map(s => `- ${s}`).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
  return { type, title, body };
}
