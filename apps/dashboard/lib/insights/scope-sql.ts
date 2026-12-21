import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { loopOpenSql } from "@/lib/loop-sql";
import type { Scope } from "./scope";
import { accountFiltersSql } from "@/lib/account-filters-sql";

// SQL fragments for an Insights scope. Every query aliases items as `i`.
// `filtersSql` narrows by everything but the date range (snapshot metrics such
// as open loops use it alone); `inRange` adds the range on a timestamp.

const TIER_SQL: Record<string, SQL> = {
  enterprise: sql`a.arr_cents >= 10000000`,
  mid: sql`a.arr_cents >= 1000000 and a.arr_cents < 10000000`,
  smb: sql`a.arr_cents > 0 and a.arr_cents < 1000000`,
  none: sql`a.arr_cents <= 0`,
};

/** Unmerged items in the workspace that match every filter in `s`. */
export function filtersSql(ws: string, s: Scope, meId: string): SQL {
  const parts: SQL[] = [sql`i.workspace_id = ${ws}::uuid`, sql`i.merged_into_id is null`];
  if (s.account) parts.push(sql`i.account_id = ${s.account}::uuid`);
  if (s.tier) parts.push(sql`exists (select 1 from accounts a where a.id = i.account_id and ${TIER_SQL[s.tier]})`);
  if (s.type) parts.push(sql`i.type = ${s.type}`);
  if (s.source) parts.push(s.source === "native" ? sql`i.source is null` : sql`i.source = ${s.source}`);
  if (s.tag) parts.push(sql`exists (select 1 from item_tags it where it.item_id = i.id and it.tag_id = ${s.tag}::uuid)`);
  if (s.assignee === "me") parts.push(sql`i.assignee_id = ${meId}::uuid`);
  else if (s.assignee === "none") parts.push(sql`i.assignee_id is null`);
  else if (s.assignee) parts.push(sql`i.assignee_id = ${s.assignee}::uuid`);
  if (s.initiative === "none") parts.push(sql`i.initiative_id is null`);
  else if (s.initiative) parts.push(sql`i.initiative_id = ${s.initiative}::uuid`);
  if (s.line === "none") parts.push(sql`(i.product_area_id is null or crumb_area_line(i.product_area_id) is null)`);
  else if (s.line) parts.push(sql`crumb_area_line(i.product_area_id) = ${s.line}::uuid`);
  if (s.area) parts.push(sql`i.product_area_id in (select pa.id from product_areas pa where pa.id = ${s.area}::uuid or pa.parent_id = ${s.area}::uuid)`);
  for (const f of accountFiltersSql({ arr: null, cohort: s.cohort ?? null, fields: s.fields }, sql`0`,
    sql`((select a.custom_values from accounts a where a.id = i.account_id) || i.custom_values)`, sql`i.submitter_id`)) parts.push(f);
  return sql.join(parts, sql` and `);
}

/** `col` falls in the range (both ends optional). */
export function inRange(col: SQL, since?: Date | null, until?: Date | null): SQL {
  const parts: SQL[] = [];
  if (since) parts.push(sql`${col} >= ${since.toISOString()}::timestamptz`);
  if (until) parts.push(sql`${col} < ${until.toISOString()}::timestamptz`);
  return parts.length ? sql.join(parts, sql` and `) : sql`true`;
}

export const isOpenSql = loopOpenSql(sql`i.status`);

/** First non-internal vendor reply per item. */
export const FIRST_REPLY = sql`(
  select item_id, min(created_at) as at from replies
  where workspace_user_id is not null and internal = false group by item_id
)`;

/** First move to shipped or declined per item: the decision the loop waits on. */
export const FIRST_OUTCOME = sql`(
  select item_id, min(at) as at from status_events
  where to_status in ('shipped','declined') group by item_id
)`;

/** First status email about an outcome per item: the customer heard it. */
export const FIRST_TOLD = sql`(
  select item_id, min(sent_at) as at from customer_notifications
  where kind = 'status' and to_status in ('shipped','declined') group by item_id
)`;

/**
 * Each item's group ARR: its account and those of duplicates merged into it,
 * rolled up through the account hierarchy so a location, its account and its
 * parent group count once (crumb_item_impact, migration 0060).
 */
export const GROUP_ARR = sql`(select arr from crumb_item_impact(i.id))`;
/** Locations behind each item (asking, or under an account or parent that asks). */
export const GROUP_LOCATIONS = sql`(select locations from crumb_item_impact(i.id))`;
/** Accounts behind each item; a location counts as its billing account. */
export const GROUP_REACH = sql`(
  select count(distinct case when ga.level = 'location' and ga.parent_account_id is not null then ga.parent_account_id else ga.id end)::int
  from items g join accounts ga on ga.id = g.account_id where g.id = i.id or g.merged_into_id = i.id
)`;
