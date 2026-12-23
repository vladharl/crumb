import type { NeedsItem } from "./needs-you";

/** One request and everything it waits on; `lead` is the most pressing. */
export type NeedsCard = { lead: NeedsItem; more: NeedsItem[] };

/**
 * One card per request, in the order of the list (arrangeNeeds). Items that
 * aren't about a request each keep a card of their own.
 */
export function groupNeeds(items: NeedsItem[]): NeedsCard[] {
  const cards = new Map<string, NeedsCard>();
  for (const n of items) {
    const id = n.href.startsWith("/thread/") ? n.href : n.key;
    const card = cards.get(id);
    if (card) card.more.push(n);
    else cards.set(id, { lead: n, more: [] });
  }
  return [...cards.values()];
}
