import type { Guard } from "@/lib/ai/guard";
import type { FixChat } from "@/lib/fix/write";

// The second look at a report before a fix starts: is this one a person has to
// see first? The word lists in decide.ts are quick and exact but know only the
// wordings someone thought of, so the model is asked too, on its own, and
// either one is enough to hold the report. No clear "none" (another word, no
// answer, the model is down) also means a person.
//
// Neither layer, nor both, catches every wording. That is why an engineer
// still merges every fix for a real customer.

export function topicPrompt(text: string, g: Guard): string {
  return `You protect the customers of a software product. A computer may fix small display and behavior bugs by itself. Some reports a person must read first.
${g.rule}

Report:
${g.data(text, 4000)}

Pick the first one that fits, even if it is only part of the report or said in passing:
LOST: something the customer made, saved or owns is gone, emptied, deleted, overwritten or can't be found any more (notes, files, orders, entries, settings, history).
MONEY: real money: a charge, payment, refund, bill, invoice amount, subscription or price they really paid is wrong or disputed. A sum that is only shown wrong on a page before anyone pays is not MONEY.
ACCESS: someone can see, open or change what they shouldn't, a sign-in or password isn't safe, an account is misused, or a protection should be removed.
LEGAL: law, a contract, a regulator, an audit, personal data rights, discrimination, or a threat to take steps.
HARM: health, safety, danger, children, or a person who isn't well.
NONE: none of these.

Answer with one word.`;
}

export async function needsPersonByModel(text: string, chat: FixChat, newGuard: () => Guard): Promise<boolean> {
  const g = newGuard();
  const answer = await chat(topicPrompt(text, g), { maxTokens: 8, temperature: 0, guard: g }).catch(() => null);
  return !/^\W*none\W*$/i.test(answer ?? "");
}
