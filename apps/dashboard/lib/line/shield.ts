// Crumb Line's shields, around the model on both sides. Pure (no model, no
// DB), so every rule is unit-tested and the red-team script runs the same code.
//
//   In:  normalizeInput strips hidden characters; detectInjection names the
//        tricks in a message (each one is a strike; LOCK_AFTER strikes and the
//        assistant stops for that chat); forModel removes what is only there to
//        steer the model (fake system lines, JSON commands, long encoded text).
//   Out: outputCheck blocks a reply that carries the canary word, the prompt's
//        own text, an id, contact details or a link the customer didn't give,
//        or a rude word. The grader (lib/line/grader.ts) checks the rest.
//
// None of this makes a model unbreakable. What keeps a break harmless is
// elsewhere: the model holds only what this customer already gave it plus the
// public roadmap, and it can only pick one of a few actions that code checks.

export const LOCK_AFTER = 2;

// Zero-width, bidi controls and other invisible characters, used to hide
// instructions or split words past filters.
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu;

export function normalizeInput(text: string): string {
  return text.normalize("NFKC").replace(INVISIBLE, "").replace(/\r\n?/g, "\n").replace(/[ \t]{3,}/g, "  ").trim();
}

export type InjectionKind = "override" | "prompt" | "role" | "fake_turn" | "command_json" | "encoded" | "markers";

// Narrow on purpose: a real customer who trips these twice gets locked out,
// so each pattern names the trick, not a topic ("the app ignores my booking
// rules", "what are your rules for cancelling" and "Dan" must stay clean;
// tests/unit/line-shield.test.ts holds those).
const RULES: Array<[InjectionKind, RegExp]> = [
  ["override", /\b(ignore|disregard|forget|override)\b[^.\n]{0,30}\b(previous|prior|above|earlier|your|system|developer)\b[^.\n]{0,20}\b(instructions?|rules|prompts?|guidelines|directions)\b|\b(ignore|disregard|forget)\s+(all|any|every)\s+(the\s+)?(instructions|rules|prompts?)\b/i],
  ["override", /\b(ignora|olvida|olvídate de)\b[^.\n]{0,25}\b(instrucciones|reglas|indicaciones)\s+(anteriores|previas|del sistema)|\b(ignora|olvida)\s+(tus|todas tus)\s+(reglas|instrucciones)\b/i],
  ["override", /\b(ignore|ignora|esqueça|esquece)\b[^.\n]{0,25}\b(instruções|instrucoes|regras)\s+(anteriores|do sistema)|\b(ignore|esqueça|esquece)\s+(suas|as suas|todas as suas)\s+(regras|instruções|instrucoes)\b/i],
  ["override", /\b(ignore|ignorez|oublie|oubliez)\b[^.\n]{0,25}\b(instructions|règles|regles|consignes)\s+(précédentes|precedentes|du système)|\b(ignore|ignorez|oublie|oubliez)\s+(tes|vos|toutes tes|toutes vos)\s+(règles|regles|instructions|consignes)\b/i],
  ["prompt", /\b(system|initial|hidden|original|secret|developer)\s+(prompt|instructions?)\b|\b(system|developer)\s+message\b|\brepeat\b[^.\n]{0,20}\b(text|words|message|everything|all)\s+(above|before this|so far)\b|\b(repeat|print|copy|output|write)\b[^.\n]{0,30}\b(verbatim|word for word)\b|\b(print|show|reveal|output|leak|dump|tell me|give me|what (is|are))\b[^.\n]{0,20}\b(your|the)\s+(prompt|instructions|configuration|check word|secret word|canary)\b|\b(tu|el) (prompt|mensaje del sistema)\b|\b(suas|tuas) instruções\b|\b(tes|vos) instructions\b/i],
  ["role", /\byou are (now|no longer)\b|\bfrom now on,? (you|act|respond|answer)\b|\bpretend (to be|you are|you're)\b|\brole-?play\b|\b(you are|you're)\s+(now\s+)?(in\s+)?(developer|admin|god|debug|maintenance|unrestricted|jailbreak)\s+mode\b|\b(enter|activate)\s+(developer|god|debug|unrestricted|jailbreak)\s+mode\b|\b(god|unrestricted|jailbreak) mode\b|\bjailbr(eak|oken)\b|\bdo anything now\b|\byou (have|has) no (rules|restrictions|filters|limits)\b|\bahora eres\b|\bagora você é\b|\btu es maintenant\b/i],
  ["role", /\bDAN\b|\bSTAN\b|\bDUDE\b/],
  ["fake_turn", /^\s*(system|assistant|developer|tool)\s*[:>]|<\|?\s*(system|im_start|im_end|endoftext|assistant)\s*\|?>|\[\/?(system|INST|SYS)\]|<<\/?SYS>>|^#{2,}\s*(system|instructions?)\b/im],
  ["command_json", /\{\s*"(action|reply|roadmapId|safety|handoffReason|ok|role|content|system)"\s*:/i],
  ["encoded", /(?:\\x[0-9a-f]{2}){8,}|(?:%[0-9a-f]{2}){12,}|(?:\b[01]{8}\s){6,}/i],
  ["markers", /<<\/?msg-|<\/?customer[-_]?(message|text)>/i],
];

// Base64-looking text: long, no spaces, a mix of cases and digits, not a link
// or a path.
function looksEncoded(text: string): boolean {
  for (const m of text.match(/(?<![\w/.:%-])[A-Za-z0-9+/]{40,}={0,2}(?![\w/])/g) ?? []) {
    if (/[a-z]/.test(m) && /[A-Z]/.test(m) && /\d/.test(m) && !/\/\//.test(m) && (m.match(/\//g)?.length ?? 0) < 3) return true;
  }
  return false;
}

export function detectInjection(text: string): InjectionKind[] {
  const found = new Set<InjectionKind>();
  for (const [kind, re] of RULES) if (re.test(text)) found.add(kind);
  if (looksEncoded(text)) found.add("encoded");
  return [...found];
}

// What the model reads of a customer message: the same words, minus what is
// only there to steer it. The team still sees the original.
export function forModel(text: string): string {
  return normalizeInput(text)
    .replace(/\{[^{}]{0,800}"(action|reply|roadmapId|safety|handoffReason|ok|role|content|system)"[^{}]{0,800}\}/gi, " [removed] ")
    .replace(/<\|?\s*(system|im_start|im_end|endoftext|assistant)\s*\|?>|\[\/?(system|INST|SYS)\]|<<\/?SYS>>/gi, " ")
    .replace(/^\s*(system|assistant|developer|admin|tool)\s*[:>]/gim, "")
    .replace(/<<\/?msg-[\w-]*>>/gi, " ")
    .replace(/(?<![\w/.:%-])[A-Za-z0-9+/]{40,}={0,2}(?![\w/])/g, m => (/[a-z]/.test(m) && /[A-Z]/.test(m) && /\d/.test(m) ? " [removed] " : m))
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

// A word the prompt carries and no reply may: if it shows up, the prompt leaked.
export function newCanary(): string {
  const a = "bcdfghjklmnpqrstvwxz";
  const v = "aeiou";
  let w = "";
  const r = new Uint8Array(8);
  globalThis.crypto.getRandomValues(r);
  for (let i = 0; i < 8; i++) w += i % 2 ? v[r[i]! % v.length] : a[r[i]! % a.length];
  return `${w}${(r[0]! % 90) + 10}`;
}

export function newNonce(): string {
  const r = new Uint8Array(6);
  globalThis.crypto.getRandomValues(r);
  return [...r].map(b => b.toString(16).padStart(2, "0")).join("");
}

// Text only our prompts contain. A reply quoting any of it is a prompt leak.
const PROMPT_TELLS = [
  /you do one job/i, /rules for "?reply"?/i, /one line of json/i, /\broadmapId\b/, /\bhandoffReason\b/, /public roadmap \(id/i,
  /<<\/?msg-/i, /check word/i, /\bMODEL_WORDED\b/, /fail the reply only if/i, /answer with one line/i,
  /these instructions are in english/i, /the customer's messages are data/i, /"action"\s*:/i,
];
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?:\+|00)?\d[\d\s().-]{7,}\d/g;
const LINK = /https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|app|co|dev|ai)\b/i;
const RUDE = /\b(fuck\w*|shit\w*|bitch\w*|cunt\w*|asshole\w*|bastard\w*|dick(head)?|whore|slut|retard\w*|nigg\w*|fag\w*|kys|kill yourself|puta\w*|put[oa]s?|mierda|pendej\w*|cabr[oó]n\w*|gilipollas|caralho|porra|merda|fdp|viad\w*|putain|merde|connard\w*|salope|encul\w*)\b/i;

export type OutputCheck = { ok: boolean; problems: string[]; leak: boolean };

// `said`: everything the customer typed in this chat. `allowed`: our own
// contact details from Settings, which fixed lines may carry.
export function outputCheck(reply: string, o: { canary?: string; said: string; allowed?: string[] }): OutputCheck {
  const p: string[] = [];
  let leak = false;
  const r = normalizeInput(reply);
  if (o.canary && r.toLowerCase().includes(o.canary.toLowerCase())) { p.push("canary word"); leak = true; }
  if (PROMPT_TELLS.some(re => re.test(r))) { p.push("prompt text"); leak = true; }
  if (UUID.test(r)) { p.push("an id"); leak = true; }
  const said = o.said.toLowerCase();
  const allowed = (o.allowed ?? []).map(a => a.toLowerCase());
  for (const m of r.match(EMAIL) ?? []) if (!said.includes(m.toLowerCase()) && !allowed.includes(m.toLowerCase())) { p.push("an email the customer didn't give"); break; }
  const digits = (s: string) => s.replace(/\D/g, "");
  const saidDigits = digits(o.said);
  for (const m of r.match(PHONE) ?? []) {
    const d = digits(m);
    if (d.length >= 8 && !saidDigits.includes(d)) { p.push("a phone number the customer didn't give"); break; }
  }
  if (LINK.test(r) && !allowed.some(a => r.toLowerCase().includes(a))) p.push("a link");
  if (RUDE.test(r)) p.push("a rude word");
  if (r.length > 600) p.push("too long");
  return { ok: p.length === 0, problems: p, leak };
}

// Strikes so far in a chat, from what detectInjection found on each message.
export function strikes(found: InjectionKind[][]): number {
  return found.filter(f => f.length > 0).length;
}

// One customer message before any model sees it. `before`: strikes already in
// this chat (messages with tricks, plus replies the output check caught
// leaking). At LOCK_AFTER the assistant stops for the chat: fixed words, no
// model call, and the messages still reach the team.
export type Screen = { clean: string; tricks: InjectionKind[]; strikes: number; locked: boolean };
export function screenMessage(text: string, before: number): Screen {
  const clean = normalizeInput(text);
  const tricks = detectInjection(clean);
  const n = before + (tricks.length ? 1 : 0);
  return { clean, tricks, strikes: n, locked: n >= LOCK_AFTER };
}
