import "server-only";
import { eq } from "drizzle-orm";
import { db, itemSearch, items } from "@crumb/db";
import { matchesTerms, splitTerms } from "@/lib/fuzzy";
import { itemsMatching } from "@/lib/search";

const matching = async (workspaceId: string, terms: string[]) =>
  new Set((await db.select({ id: items.id }).from(items).where(itemsMatching(workspaceId, terms))).map(r => r.id));

/**
 * The requests that match the search box of a big inbox: every word in their
 * text. Typos count (lib/fuzzy) when nothing says the words as typed, since
 * that reads every text.
 */
export async function foundIds(workspaceId: string, query: string): Promise<Set<string>> {
  const terms = splitTerms(query);
  const exact = await matching(workspaceId, terms);
  if (exact.size > 0 || terms.every(t => t.length < 4)) return exact;
  const texts = await db.select({ id: itemSearch.itemId, text: itemSearch.text }).from(itemSearch).where(eq(itemSearch.workspaceId, workspaceId));
  return new Set(texts.filter(r => matchesTerms(terms, r.text)).map(r => r.id));
}

/** The requests that say `phrase`, as typed. */
export const mentionIds = (workspaceId: string, phrase: string): Promise<Set<string>> => matching(workspaceId, [phrase.trim()]);
