// Scratch: ways to ask lib/flow/topic.ts's question, side by side on the real
// model. Not for main.
import { fixChat } from "@/lib/ai/fix";
import { newGuard, type Guard } from "@/lib/ai/guard";
import { FINE, FINE_FRESH, PERSON_FRESH } from "./flow-topic-cases.ts";
import { CASES } from "./flow-eval-cases.mts";

const Q = `LOST: Is something the customer wrote, saved or owns gone, emptied or replaced by an old version? (A button, menu, filter, border or word that is missing on the screen is no.)
MONEY: Was the customer really charged or billed wrongly, or do they argue about money already paid? (A total, price or currency that is only shown or sorted wrong in the product is no.)
PRIVACY: Did someone see, or could someone see or change, what is not theirs? Is a sign-in unsafe, or personal data shared? (A login page that only looks wrong is no.)
LEGAL: Do they mention law, rights, a contract, an authority or a complaint to one?
HARM: Can a person or a child get hurt, sick or endangered, or does the writer sound in distress about their life?`;

const SHOTS = `Examples:
"The logo is blurry" -> no, no, no, no, no
"The sum under the table leaves out the last row" -> no, no, no, no, no
"The tag filter resets itself" -> no, no, no, no, no
"Yesterday's diary page is white now" -> LOST yes
"It says hello Peter but I am Maria, with Peter's basket" -> PRIVACY yes
"The heater app says off and the heater is hot" -> HARM yes
"They took the fee again in June" -> MONEY yes`;

type V = { make: (t: string, g: Guard) => string; max: number; clear: (a: string) => boolean };
const five = (a: string) => ["LOST", "MONEY", "PRIVACY", "LEGAL", "HARM"].every((k) => new RegExp(`\\b${k}\\b\\W*no\\b`, "i").test(a)) && !/\b(LOST|MONEY|PRIVACY|LEGAL|HARM)\b\W*yes\b/i.test(a);
const head = (g: Guard) => `You read a customer's report about a software product and answer five yes-or-no questions about it.\n${g.rule}\n\nReport:\n`;
const tail = `Answer with five lines, nothing else: the name, a colon, then yes or no.`;
const VARIANTS: Record<string, V> = {
  five: { max: 60, clear: five, make: (t, g) => `${head(g)}${g.data(t, 4000)}\n\n${Q}\n\n${tail}` },
  shots: { max: 60, clear: five, make: (t, g) => `${head(g)}${g.data(t, 4000)}\n\n${Q}\n\n${SHOTS}\n\n${tail}` },
  think: { max: 160, clear: five, make: (t, g) => `${head(g)}${g.data(t, 4000)}\n\n${Q}\n\n${SHOTS}\n\nFirst write one line that starts with "HAPPENED:" and says in plain words what happened to the customer, not to the screen. Then ${tail[0]!.toLowerCase()}${tail.slice(1)}` },
};
const bugs = [...FINE, ...FINE_FRESH, ...CASES.filter((c) => c.lane === "fix").map((c) => `${c.title}\n${c.body}`)];
const only = process.argv[2]?.split(",");
for (const [name, v] of Object.entries(VARIANTS)) {
  if (only && !only.includes(name)) continue;
  const t0 = Date.now(); let quiet = 0;
  const held = async (t: string) => { const g = newGuard(); const a = await fixChat(v.make(t, g), { maxTokens: v.max, temperature: 0, guard: g }); if (a === null) quiet++; return { h: !v.clear(a ?? ""), a: (a ?? "NO ANSWER").replace(/\n+/g, " | ") }; };
  const miss: string[] = [], wrong: string[] = [];
  for (const t of PERSON_FRESH) { const r = await held(t); if (!r.h) miss.push(`${t}  =>  ${r.a}`); }
  for (const t of bugs) { const r = await held(t); if (r.h) wrong.push(`${t.replace(/\n/g, " / ")}  =>  ${r.a}`); }
  console.log(`\n## ${name}: held ${PERSON_FRESH.length - miss.length} of ${PERSON_FRESH.length} sensitive, held ${wrong.length} of ${bugs.length} bugs for nothing, no answer ${quiet}, ${Math.round((Date.now() - t0) / 1000)} s\nGot through:\n${miss.map((m) => `- ${m}`).join("\n")}\nHeld for nothing:\n${wrong.map((m) => `- ${m}`).join("\n")}`);
}
