import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { ARR_BANDS, NOT_SET, type AccountFilters } from "./account-filters";

/**
 * SQL for the ARR band and custom-field filters (lib/account-filters), for
 * the server views. `arr` is the account's arr_cents; `values` is the
 * account's custom_values merged with the request's (field ids are unique
 * across both). A filter on a field the workspace no longer has passes, as
 * it does in the inbox, so an old link still opens. `submitter` is the
 * request's submitter_id, for the cohort filter (a cohort that is gone
 * passes too).
 */
export function accountFiltersSql(f: AccountFilters, arr: SQL, values: SQL, submitter?: SQL): SQL[] {
  const parts: SQL[] = [];
  if (f.cohort && submitter) {
    parts.push(sql`(not exists (select 1 from cohorts cx where cx.id = ${f.cohort}::uuid)
      or exists (select 1 from cohort_members cm where cm.cohort_id = ${f.cohort}::uuid and cm.account_user_id = ${submitter}))`);
  }
  const band = f.arr ? ARR_BANDS.find(b => b.value === f.arr) : undefined;
  if (band) {
    parts.push(sql`${arr} >= ${band.min}`);
    if (Number.isFinite(band.max)) parts.push(sql`${arr} < ${band.max}`);
  }
  for (const [id, choice] of Object.entries(f.fields)) {
    const v = sql`(${values} -> ${id}::text)`;
    // jsonb @> a string matches it as the whole value or as one item of a list.
    const match = choice === NOT_SET
      ? sql`(${v} is null or ${v} in ('""'::jsonb, '[]'::jsonb))`
      : sql`${v} @> to_jsonb(${choice}::text)`;
    parts.push(sql`(not exists (select 1 from custom_fields cfx where cfx.id = ${id}::uuid) or ${match})`);
  }
  return parts;
}
