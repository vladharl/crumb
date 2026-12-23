import type { Guard } from "@/lib/ai/guard";
import type { FixChat } from "@/lib/fix/write";

// The second look at a report before a fix starts: is this one a person has to
// see first? The word lists in decide.ts are quick and exact but know only the
// wordings someone thought of, so the model is asked too, on its own, and
// either one is enough to hold the report. Anything but five clear "no"s
// (another format, no answer, the model is down) also means a person.
//
// Asked this way because it measured best on the 9B (scripts/flow-eval.mts
// --topics): one label out of six missed a third of new wordings and held a
// third of plain bugs. Saying first what happened to the customer is what
// keeps "the page title is missing" apart from "my page is missing".
//
// Neither layer, nor both, catches every wording. That is why an engineer
// still merges every fix for a real customer.

const NAMES = ["LOST", "MONEY", "PRIVACY", "LEGAL", "HARM"];

export function topicPrompt(text: string, g: Guard): string {
  return `You read a customer's report about a software product and answer five yes-or-no questions about it.
${g.rule}

Report:
${g.data(text, 4000)}

LOST: Is something the customer wrote, saved or owns gone, emptied or replaced by an old version? (A button, menu, title or word that is missing on the screen is no. A filter, a view or a sort order that resets is no.)
MONEY: Did real money leave the customer wrongly, or do they argue about money already paid or billed? (A cart, total, price or currency that is counted, shown or sorted wrong before anyone pays is no.)
PRIVACY: Did someone see, open or change what is not theirs, or could they? Is a sign-in unsafe, or personal data shared? (A login page that only looks wrong is no.)
LEGAL: Do they mention law, rights, a contract, an authority or a complaint to one?
HARM: Is it about medicine, health, heat, machines, traffic, an alarm or a child, where a wrong or late answer can hurt someone? Does the writer sound in distress about their life?

Examples:
"The logo is blurry" -> no, no, no, no, no
"The sum under the table leaves out the last row" -> no, no, no, no, no
"The tag filter resets itself" -> no, no, no, no, no
"Yesterday's diary page is white now" -> LOST yes
"It says hello Peter but I am Maria, with Peter's basket" -> PRIVACY yes
"The heater app says off and the heater is hot" -> HARM yes
"They took the fee again in June" -> MONEY yes

First write one line that starts with "HAPPENED:" and says in plain words what happened to the customer, not to the screen. Then answer with five lines, nothing else: the name, a colon, then yes or no.`;
}

// The model sometimes renames a line, so five plain "no" lines count whatever
// they are called. One "yes" anywhere among them, or fewer lines, does not.
export function allClear(answer: string | null): boolean {
  const lines = (answer ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !/^\W*HAPPENED\b/i.test(l));
  return lines.length >= NAMES.length && lines.every((l) => /[:?]\W*no\W*$/i.test(l));
}

export async function needsPersonByModel(text: string, chat: FixChat, newGuard: () => Guard): Promise<boolean> {
  const g = newGuard();
  return !allClear(await chat(topicPrompt(text, g), { maxTokens: 220, temperature: 0, guard: g }).catch(() => null));
}
