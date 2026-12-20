// Moderation for posts and comments on the public portal. Pure and cheap: it
// runs on every submission, before anything is stored, with no AI spend.
//
// score is 0 to 1. At or above FLAG_AT the post waits for a teammate even when
// the workspace publishes posts at once. flags say why, in words a teammate
// reads in the approval queue.

export const FLAG_AT = 0.5;

// Common English profanity. Matched as whole words (so "class" or "Scunthorpe"
// pass) and masked in what is stored for the public, keeping the first letter.
const PROFANITY = [
  "fuck", "fucking", "fucked", "fucker", "motherfucker", "shit", "shitty", "bullshit",
  "bitch", "bastard", "asshole", "dick", "cunt", "piss", "wanker", "twat", "slut", "whore",
];
const PROFANITY_RE = new RegExp(`\\b(${PROFANITY.join("|")})\\b`, "gi");

// Words that show up in spam far more than in product feedback.
const SPAM_WORDS = [
  "casino", "viagra", "cialis", "crypto giveaway", "airdrop", "forex", "binary options",
  "loan offer", "seo services", "backlinks", "escort", "onlyfans", "whatsapp me", "telegram me",
  "work from home", "make money", "bitcoin doubler", "click here",
];

const URL_RE = /\bhttps?:\/\/[^\s)]+|\bwww\.[^\s)]+/gi;

export type Moderation = { score: number; flags: string[]; title: string; body: string };

export function maskProfanity(text: string): string {
  return text.replace(PROFANITY_RE, w => w[0] + "*".repeat(w.length - 1));
}

export function moderate(input: {
  title: string;
  body: string;
  // Posts this person made on the portal in the last hour, this one excluded.
  recentByAuthor?: number;
  // The author's earlier posts were rejected or they are new today.
  newAuthor?: boolean;
}): Moderation {
  const text = `${input.title}\n${input.body}`;
  const lower = text.toLowerCase();
  const flags: string[] = [];
  let score = 0;

  const links = text.match(URL_RE)?.length ?? 0;
  if (links >= 3) { score += 0.5; flags.push(`${links} links`); }
  else if (links > 0 && input.newAuthor) { score += 0.25; flags.push("link from a new poster"); }

  const spam = SPAM_WORDS.filter(w => lower.includes(w));
  if (spam.length) { score += 0.35 * Math.min(spam.length, 2); flags.push(`spam words: ${spam.slice(0, 3).join(", ")}`); }

  const letters = input.title.replace(/[^a-z]/gi, "");
  if (letters.length >= 12 && letters === letters.toUpperCase()) { score += 0.2; flags.push("title in capitals"); }

  if (/(.)\1{7,}/.test(text)) { score += 0.2; flags.push("repeated characters"); }

  if (PROFANITY_RE.test(text)) { score += 0.2; flags.push("profanity (masked)"); }
  PROFANITY_RE.lastIndex = 0;

  if ((input.recentByAuthor ?? 0) >= 3) { score += 0.4; flags.push("many posts in an hour"); }

  if (input.title.trim().length < 6) { score += 0.15; flags.push("very short title"); }

  return {
    score: Math.min(1, Math.round(score * 100) / 100),
    flags,
    title: maskProfanity(input.title),
    body: maskProfanity(input.body),
  };
}

// Similar posts while typing: ideas that share real words with the draft
// title, best first. Same word-overlap rule as the widget's "Is this planned?".
export function similarPosts<T extends { title: string; body?: string | null }>(draft: string, posts: T[], limit = 3): T[] {
  const words = new Set(draft.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 4));
  if (!words.size) return [];
  return posts
    .map(p => {
      const t = p.title.toLowerCase().split(/[^\p{L}\p{N}]+/u);
      const b = new Set((p.body ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u));
      const s = t.filter(w => words.has(w)).length * 2 + [...b].filter(w => words.has(w)).length;
      return { p, s };
    })
    .filter(x => x.s >= 2)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map(x => x.p);
}
