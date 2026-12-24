import "server-only";
import { sql, type SQL } from "drizzle-orm";

// Who is behind a request, in SQL. A request stands for the ones merged into
// it, so its customers are its own and theirs. Each `item` here is the alias
// of an unmerged row of items, such as sql`i`.

/** The accounts asking for `item`, as a uuid[] (one account can be in it twice). */
export const askersSql = (item: SQL): SQL => sql`array(select g.account_id from items g where g.id = ${item}.id or g.merged_into_id = ${item}.id)`;

/** `account` asked for `item`, on it or on a request merged into it. */
export const askedBySql = (item: SQL, account: SQL): SQL => sql`(${item}.account_id = ${account}
  or exists (select 1 from items g where g.merged_into_id = ${item}.id and g.account_id = ${account}))`;

/** ARR behind `item`, each company once, and its number of customers. */
export const itemArrSql = (item: SQL): SQL => sql`crumb_accounts_arr(${askersSql(item)})`;
export const itemReachSql = (item: SQL): SQL => sql`crumb_accounts_count(${askersSql(item)})`;

/**
 * Someone who asked for `item` hasn't heard that it is `status`: no email, no
 * note that a teammate told them, and no mass message. One rule for Tell
 * customers, Reports and the weekly email. Someone who left the merged group
 * is not waiting.
 */
export const untoldSql = (item: SQL, status: SQL = sql`${item}.status`): SQL => sql`exists (
  select 1 from items g where (g.id = ${item}.id or (g.merged_into_id = ${item}.id and g.status = 'duplicate'))
    and not exists (
      select 1 from customer_notifications c join items ci on ci.id = c.item_id
      where (ci.id = ${item}.id or ci.merged_into_id = ${item}.id) and c.account_user_id = g.submitter_id
        and c.kind = 'status' and c.to_status = ${status})
    and not exists (
      select 1 from notices n join notice_recipients r on r.notice_id = n.id
      where n.item_id = ${item}.id and n.to_status = ${status} and r.account_user_id = g.submitter_id and r.state = 'sent'))`;
