import { sql, type SQL } from "drizzle-orm";
import { likeContains } from "@/lib/like";

// Search over everything a person can search a request by: its own text fields
// (incl. AI summary, translations, linked ticket key and status, the widget's
// page/app context), its status as the app shows it, the account, the
// requester's name and email, the assignee, the initiative, the tags, every
// reply body (internal + customer) and attachment filenames.
//
// The text is stored in item_search, one lowercased, whitespace-collapsed
// string per request, and database triggers keep it current. The one definition
// of what is in it is crumb_item_search_text() (migration 0101). Shared by the
// inbox, the ⌘K palette and the MCP search tool, so they always agree on what
// is searchable.

/** The stored search text, for a select FROM items. */
export const itemSearchText = sql<string>`(SELECT s.text FROM item_search s WHERE s.item_id = items.id)`;

/**
 * Condition for a query FROM items: the request is in this workspace and its
 * search text contains every term. A term is matched as written, case aside:
 * it may hold spaces, and % _ \ are ordinary characters. A trigram index
 * answers terms of 3+ characters; shorter ones read the workspace's texts.
 */
export function itemsMatching(workspaceId: string, terms: readonly string[]): SQL {
  const has = terms.map((t) => sql` AND s.text LIKE lower(${likeContains(t)})`);
  return sql`items.id IN (SELECT s.item_id FROM item_search s WHERE s.workspace_id = ${workspaceId}${sql.join(has)})`;
}
