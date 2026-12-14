import { sql } from "drizzle-orm";

// Everything a person can search an item by, as one lowercased,
// whitespace-collapsed string: its own text fields (incl. AI summary,
// translations, linked ticket key and status, the widget's page/app context),
// the account, the requester's name and email, the assignee, the initiative,
// the tags, every reply body (internal + customer) and attachment filenames.
// Shared by the inbox search box, the ⌘K palette and the MCP search tool, so
// they always agree on what is searchable. Correlated subqueries only, with
// fully-qualified refs (drizzle renders `${col}` unqualified inside raw sql),
// so it works in any select FROM items and reaches only rows tied to that
// item, never another workspace's.
// ('\\s' because a single backslash in this template degrades to plain "s".)
// ponytail: built per row at query time; add a generated tsvector or pg_trgm
// index if a large workspace makes search slow.
export const itemSearchText = sql<string>`lower(regexp_replace(
  concat_ws(' ',
    items.short_id, items.title, items.type, items.status, items.source,
    items.body, items.ai_summary, items.title_translated, items.body_translated,
    items.external_ticket_id, items.external_status,
    items.context->>'page_url', items.context->>'page_title', items.context->>'app_version',
    (SELECT a.name FROM accounts a WHERE a.id = items.account_id),
    (SELECT concat_ws(' ', au.name, au.email) FROM account_users au WHERE au.id = items.submitter_id),
    (SELECT wu.name FROM workspace_users wu WHERE wu.id = items.assignee_id),
    (SELECT concat_ws(' ', i.name, i.short_id) FROM initiatives i WHERE i.id = items.initiative_id),
    (SELECT string_agg(t.name, ' ') FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = items.id),
    (SELECT string_agg(rs.body, ' ') FROM replies rs WHERE rs.item_id = items.id),
    (SELECT string_agg(f.filename, ' ') FROM attachments f JOIN replies fr ON fr.id = f.reply_id WHERE fr.item_id = items.id)
  ), '\\s+', ' ', 'g'))`;
