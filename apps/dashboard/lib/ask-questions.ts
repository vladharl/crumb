// The questions Ask offers. The public demo answers exactly these, from its own
// data (lib/ask-demo.ts), so every place that suggests a question reads this file.

/** Under the box on /ask. The server routes each one to feedback or usage. */
export const ASK_EXAMPLES: readonly string[] = [
  "What do enterprise accounts want before renewal?",
  "Which bugs are blocking the most customers?",
  "How many accounts were active in the last 30 days?",
  "What integrations are people asking for?",
  "Is adoption of the new dashboard trending up?",
];

const LONGEST = "Which enterprise accounts are waiting the longest";
const MOST = "What do customers ask for most";
const REPEAT = "Which bugs come up again and again";

/** On Reports, about the view being read. `scopeText` is "" or " for <account>". */
export function viewQuestions(scopeText = ""): string[] {
  return [LONGEST, MOST, REPEAT].map((q) => `${q}${scopeText}?`);
}

export const DEMO_EXAMPLES: readonly string[] = [
  `${LONGEST}?`, `${MOST}?`, ASK_EXAMPLES[1]!, ASK_EXAMPLES[0]!, ASK_EXAMPLES[2]!,
];

export type DemoTopic = "waiting" | "most" | "bugs" | "renewal" | "active";
const TOPICS: Record<string, DemoTopic> = {
  [LONGEST]: "waiting", [MOST]: "most", [REPEAT]: "bugs",
  [ASK_EXAMPLES[0]!.slice(0, -1)]: "renewal",
  [ASK_EXAMPLES[1]!.slice(0, -1)]: "bugs",
  [ASK_EXAMPLES[2]!.slice(0, -1)]: "active",
};
const norm = (s: string) => s.trim().replace(/\s+/g, " ").replace(/\?+$/, "").toLowerCase();

/** Which suggested question this is, and the account it is about. Null for any other question. */
export function demoTopic(question: string): { topic: DemoTopic; account: string | null } | null {
  const q = norm(question);
  for (const [text, topic] of Object.entries(TOPICS)) {
    const base = text.toLowerCase();
    if (q === base) return { topic, account: null };
    if ([LONGEST, MOST, REPEAT].includes(text) && q.startsWith(`${base} for `)) return { topic, account: q.slice(base.length + 5) };
  }
  return null;
}
