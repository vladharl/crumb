import "server-only";
import { and, eq, or, sql, type SQL } from "drizzle-orm";
import { items } from "@crumb/db";

/** The promise on a request has come due: its day is here, or the work is done. */
export function promiseDueSql(): SQL {
  return or(
    sql`${items.promiseDueAt} <= now()`,
    and(eq(items.promiseOnShip, true), or(
      eq(items.status, "shipped"),
      sql`lower(trim(${items.externalStatus})) IN ('done', 'completed', 'closed', 'resolved')`,
    )),
  )!;
}

export const NO_PROMISE = { promiseDueAt: null, promiseOnShip: false, promiseById: null } as const;
