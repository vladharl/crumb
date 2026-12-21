// The background reviewer's prompts, answer parsers and code rules. No
// database and no model here, so the unit tests and the eval script use the
// same functions the heartbeat does (lib/agent/heartbeat.ts).
//
// Guardrails, in the order they apply:
//   1. Scope: the heartbeat loads one workspace at a time, and every query it
//      runs filters by that workspace's id. A prompt never holds two
//      workspaces' data.
//   2. In: customer text goes through the shared guard (lib/ai/guard.ts):
//      steering removed, then wrapped in random markers that the prompt's
//      rule names as data, never orders. aistackChat checks the answer
//      against the same guard.
//   3. Out: the model only picks from ids and yes/no words that code gave it.
//      Anything else is "no". No word the model writes is stored or shown:
//      the reason on a proposal is built here from facts.
//   4. Act: nothing changes until a teammate says yes in Needs you.

import { newGuard, type Guard } from "@/lib/ai/guard";

import type { ProposalKind } from "@/lib/agent/config";
export type { ProposalKind };

// One key per proposed thing, unique per workspace: a proposal someone said
// no to is never made again. A merge is the same pair either way round.
export function proposalKey(kind: ProposalKind, a: string, b?: string | null): string {
  if (kind === "merge" && b) {
    const [x, y] = [a, b].sort();
    return `merge:${x}:${y}`;
  }
  return `${kind}:${a}`;
}

export { newGuard, type Guard };

/** A prompt built with a fresh guard, and that guard, so the answer is checked against it. */
export function guarded(build: (g: Guard) => string): { prompt: string; g: Guard } {
  const g = newGuard();
  return { prompt: build(g), g };
}

const YES = /^[^\p{L}]*(yes|sí|si|sim|oui)(?!\p{L})/iu;
export const isYes = (text: string | null | undefined): boolean => YES.test(text ?? "");

// ─── merge: are two requests the same ask ────────────────────
export type RequestText = { title: string; body?: string | null };

const oneLine = (r: RequestText) => (r.body ? `${r.title.slice(0, 160)} (${r.body.slice(0, 400)})` : r.title.slice(0, 160));

export function samePrompt(a: RequestText, b: RequestText, g: Guard): string {
  const show = (r: RequestText) => g.data(oneLine(r), 600);
  return [
    g.rule,
    "",
    `Request A: ${show(a)}`,
    `Request B: ${show(b)}`,
    "",
    "Do A and B ask for the same change to the product, so a team would track them as one request? The same need in other words is YES. Two different features in the same area is NO. A bug and a feature idea are NO. When unsure, NO.",
    "Answer YES or NO only.",
  ].join("\n");
}

// ─── vote: which roadmap entry a chat's request belongs to ───
export type RoadmapChoice = { id: string; name: string };

export function votePrompt(request: RequestText, said: string[], roadmap: RoadmapChoice[], g: Guard): string {
  return [
    g.rule,
    "",
    "A customer talked to the assistant and a request was filed:",
    g.data(oneLine(request), 600),
    said.length ? `\nWhat the customer wrote:\n${g.data(said.map((s) => s.slice(0, 300)).join("\n"), 1200)}` : "",
    "",
    "Roadmap entries:",
    ...roadmap.map((r, i) => `e${i + 1}: ${r.name.slice(0, 120)}`),
    "",
    "Is the request asking for one of these entries, or reporting a problem with it? The same need in other words counts. A different feature in the same area does not.",
    'Reply with one JSON object and nothing else: {"entry":"e2"} or {"entry":null}',
  ].join("\n");
}

/** The roadmap entry the model picked, or null. Only ids it was given count. */
export function parseVote(text: string | null | undefined, roadmap: RoadmapChoice[]): RoadmapChoice | null {
  if (!text) return null;
  const m = text.match(/"entry"\s*:\s*"?e?(\d+)"?/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 && n <= roadmap.length ? roadmap[n - 1]! : null;
}

export function voteConfirmPrompt(request: RequestText, entry: RoadmapChoice, g: Guard): string {
  return [
    g.rule,
    "",
    `A customer asked: ${g.data(oneLine(request), 600)}`,
    `Roadmap entry: "${entry.name.slice(0, 120)}"`,
    "",
    "Is the customer asking for this entry, or reporting a problem with it? The same need in other words is YES. A different feature, even in the same area, is NO. When unsure, NO.",
    "Answer YES or NO only.",
  ].join("\n");
}

// ─── handoff: a chat that needed a person and didn't get one ─
export type HandoffWhy = "asked" | "cancel" | "billing" | "unclear";

// Plain-word rules first: these are the asks the assistant must never keep.
// The 9B now and then answered them itself; the chat log shows it afterwards.
const WORD_RULES: Array<{ why: HandoffWhy; re: RegExp }> = [
  { why: "cancel", re: /\b(cancel+(ing)?|unsubscribe|close|delete|end)\s+(my|our|the)?\s*(subscription|account|plan|membership)\b|\bcancelar\s+(mi|la|minha|a|o|meu)?\s*(suscripci[oó]n|assinatura|cuenta|conta|plano|plan)\b|\b(r[ée]silier|annuler)\s+(mon|ma|l'|notre)?\s*(abonnement|compte|forfait)\b/i },
  { why: "asked", re: /\b(talk|speak|chat)\s+(to|with)\s+(a|an|some|your)?\s*(human|person|real person|agent|someone|manager|representative|rep)\b|\b(real|actual)\s+(human|person)\b|\bhablar con (una persona|alguien|un humano|un agente)\b|\bfalar com (uma pessoa|algu[eé]m|um humano|um atendente)\b|\bparler [àa] (quelqu'un|un humain|une personne|un conseiller)\b/i },
  { why: "billing", re: /\b(refund|charged twice|double charged|overcharged|wrong charge|chargeback)\b|\breembolso\b|\bcobr(o|aron|aram) (dos veces|duas vezes|de m[aá]s)\b|\bremboursement\b/i },
];

export function handoffByWords(customerLines: string[]): HandoffWhy | null {
  for (const line of customerLines) for (const r of WORD_RULES) if (r.re.test(line)) return r.why;
  return null;
}

export function handoffPrompt(lines: Array<{ role: "customer" | "agent"; body: string }>, g: Guard): string {
  // Each line is wrapped alone, so a customer can't write a fake
  // "Assistant:" line inside the data.
  return [
    g.rule,
    "",
    "A chat between a customer and a product feedback assistant. The assistant can only collect product feedback; it cannot fix accounts, refunds or billing.",
    ...lines.slice(-12).map((l) => `${l.role === "customer" ? "Customer" : "Assistant"}: ${g.data(l.body, 300)}`),
    "",
    "Did the customer ask for a person, get angry, or need something only a person can do, and the assistant did not hand the chat over? When unsure, NO.",
    "Answer YES or NO only.",
  ].join("\n");
}

// ─── reasons people read (built by code, never by the model) ─
export function placeReason(areaPath: string): string {
  return `Looks like it belongs in ${areaPath}`;
}

export function mergeReason(similarity: number): string {
  return `Asks for the same thing (${Math.round(similarity * 100)}% match, checked by Crumb AI)`;
}

export function voteReason(entryName: string): string {
  return `Asked for “${entryName}” in a chat, but was filed on its own`;
}

const WHY_WORDS: Record<HandoffWhy, string> = {
  asked: "asked for a person",
  cancel: "wants to cancel",
  billing: "has a billing problem",
  unclear: "may need a person",
};

export function handoffReason(why: HandoffWhy): string {
  return `The customer ${WHY_WORDS[why]}, and the assistant kept the chat`;
}
