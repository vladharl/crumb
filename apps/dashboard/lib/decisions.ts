import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@crumb/db";
import { DECISION_STATUSES } from "@/lib/workflow";

export const LIMIT = 300;
const STATUSES = ["planned", "deferred", "declined"] as const;

/** A spreadsheet cell. Customers write titles, so a leading = + - @ gets a '. */
export function csvCell(raw: string): string {
  const v = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export type DecisionRow = {
  short_id: string; title: string; to_status: string; reason: string | null;
  owner: string | null; by: string | null; at: string | Date; account: string;
};

/** Every accepted, parked and declined decision, newest first: who owns it and why. */
export async function loadDecisions(workspaceId: string, status: string | null, ownerId: string | null, limit = LIMIT): Promise<DecisionRow[]> {
  const st = status && DECISION_STATUSES.has(status) ? [status] : [...STATUSES];
  return (await db.execute(sql`
    select i.short_id, i.title, e.to_status, e.reason, o.name as owner, b.name as by, e.at, a.name as account
    from status_events e
    join items i on i.id = e.item_id
    join accounts a on a.id = i.account_id
    left join workspace_users o on o.id = coalesce(e.owner_workspace_user_id, e.by_workspace_user_id)
    left join workspace_users b on b.id = e.by_workspace_user_id
    where i.workspace_id = ${workspaceId} and e.from_status is not null
      and e.to_status in (${sql.join(st.map(x => sql`${x}`), sql`, `)})
      ${ownerId ? sql`and coalesce(e.owner_workspace_user_id, e.by_workspace_user_id) = ${ownerId}` : sql``}
    order by e.at desc
    limit ${limit}`)) as unknown as DecisionRow[];
}

