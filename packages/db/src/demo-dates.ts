import { and, eq, getTableColumns, is, sql, type SQL } from "drizzle-orm";
import { getTableConfig, PgTable, PgTimestamp, type PgColumn } from "drizzle-orm/pg-core";
import { db } from "./client";
import * as schema from "./schema";

// The public demo is seeded once, with dates relative to that moment. This
// moves every one of them forward by whole days, so "2 hours ago" stays true
// without a reseed: ids, links and signed-in visitors are untouched.

const DAY = 86_400_000;
export const DEMO_NAME = "Googol";
/** How old the seed makes the workspace. createdAt plus this is the day the
 *  demo's dates are written for, so no column has to remember the last move. */
export const DEMO_AGE_DAYS = 200;

const { workspaces, initiatives } = schema;

// Sign-in and credential rows keep real time (a move would extend them), and
// the security log refuses updates.
const KEEP = new Set<PgTable>([
  schema.sessions, schema.magicTokens, schema.setupTokens, schema.pendingSignups, schema.apiKeys,
  schema.oauthClients, schema.oauthCodes, schema.oauthRefreshTokens, schema.scimTokens, schema.auditEvents,
]);

// JSON that holds dates as text.
const JSON_DATES: PgColumn[] = [
  schema.items.context, schema.accounts.success, workspaces.discord, workspaces.success,
];

// Dates the seed can put ahead of now. Every other column records something
// that happened, so it never moves past now.
const AHEAD = /due|target|renewal|close|expires|until|next/;

/** Whole days the demo is behind. */
export function demoDaysBehind(createdAt: Date, now = Date.now()): number {
  return Math.max(0, Math.floor((now - createdAt.getTime()) / DAY) - DEMO_AGE_DAYS);
}

/** Every ISO date or date-time inside a JSON value, moved by whole days. */
export function moveJsonDates<T>(value: T, days: number): T {
  if (typeof value === "string") {
    if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?Z)?$/.test(value)) return value;
    const iso = new Date(Date.parse(value) + days * DAY).toISOString();
    return (value.length === 10 ? iso.slice(0, 10) : iso) as T;
  }
  if (Array.isArray(value)) return value.map((v) => moveJsonDates(v, days)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, moveJsonDates(v, days)])) as T;
  }
  return value;
}

const quarterOf = (ms: number) => { const d = new Date(ms); return d.getUTCFullYear() * 4 + Math.floor(d.getUTCMonth() / 3); };

/** "2026-Q4" moved by a number of quarters. */
export function moveQuarter(value: string, by: number): string {
  const m = /^(\d{4})-Q([1-4])$/.exec(value);
  if (!m) return value;
  const n = Number(m[1]) * 4 + Number(m[2]) - 1 + by;
  return `${Math.floor(n / 4)}-Q${(n % 4) + 1}`;
}

/** Which rows of a table belong to the workspace: by its own workspace_id, or
 *  through the first parent that has one. Null when the table has no owner. */
function owned(table: PgTable, wsId: string, seen: PgTable[] = []): SQL | null {
  if (table === workspaces) return eq(workspaces.id, wsId);
  const own = Object.values(getTableColumns(table)).find((c) => c.name === "workspace_id");
  if (own) return eq(own, wsId);
  for (const fk of getTableConfig(table).foreignKeys) {
    const { columns, foreignTable, foreignColumns } = fk.reference();
    if (columns.length !== 1 || foreignTable === table || seen.includes(foreignTable)) continue;
    const parent = owned(foreignTable, wsId, [...seen, table]);
    if (parent) return sql`${columns[0]} IN (SELECT ${foreignColumns[0]} FROM ${foreignTable} WHERE ${parent})`;
  }
  return null;
}

const tables = (Object.values(schema) as unknown[]).filter((t): t is PgTable => is(t, PgTable));

/** Bring the demo's dates up to today. Does nothing until a full day has
 *  passed, and refuses a workspace the seed didn't build. */
export async function freshenDemo(slug: string, now = Date.now()): Promise<{ days: number }> {
  return db.transaction(async (tx) => {
    const [ws] = await tx.select({ id: workspaces.id, name: workspaces.name, createdAt: workspaces.createdAt })
      .from(workspaces).where(eq(workspaces.slug, slug)).for("update");
    if (!ws || ws.name !== DEMO_NAME) return { days: 0 };
    const days = demoDaysBehind(ws.createdAt, now);
    if (!days) return { days };

    const at = sql`${new Date(now).toISOString()}::timestamptz`;
    for (const table of tables) {
      if (KEEP.has(table)) continue;
      const cols = Object.values(getTableColumns(table)).filter((c) => is(c, PgTimestamp));
      const where = cols.length ? owned(table, ws.id) : null;
      if (!where) continue;
      const set = cols.map((c) => {
        const moved = sql`${c} + make_interval(days => ${days}::int)`;
        const name = sql.identifier(c.name);
        // LEAST skips NULL, so an empty date must take the ELSE and stay empty.
        return AHEAD.test(c.name)
          ? sql`${name} = ${moved}`
          : sql`${name} = CASE WHEN ${c} <= ${at} THEN LEAST(${moved}, ${at}) ELSE ${moved} END`;
      });
      await tx.execute(sql`UPDATE ${table} SET ${sql.join(set, sql`, `)} WHERE ${where}`);
    }

    for (const col of JSON_DATES) {
      const id = getTableColumns(col.table as PgTable).id as PgColumn;
      const rows = await tx.select({ id, value: col }).from(col.table as PgTable).where(owned(col.table as PgTable, ws.id)!);
      for (const row of rows) {
        const next = moveJsonDates(row.value, days);
        if (JSON.stringify(next) === JSON.stringify(row.value)) continue;
        await tx.execute(sql`UPDATE ${col.table} SET ${sql.identifier(col.name)} = ${JSON.stringify(next)}::jsonb WHERE ${eq(id, row.id)}`);
      }
    }

    const was = ws.createdAt.getTime() + DEMO_AGE_DAYS * DAY;
    const quarters = quarterOf(was + days * DAY) - quarterOf(was);
    if (quarters) {
      const planned = await tx.select({ id: initiatives.id, q: initiatives.targetQuarter }).from(initiatives).where(eq(initiatives.workspaceId, ws.id));
      for (const { id, q } of planned) {
        if (q) await tx.update(initiatives).set({ targetQuarter: moveQuarter(q, quarters) }).where(and(eq(initiatives.id, id), eq(initiatives.workspaceId, ws.id)));
      }
    }
    // An item aimed at a day takes that day's quarter.
    await tx.execute(sql`UPDATE ${initiatives} SET target_quarter = to_char(target_date AT TIME ZONE 'UTC', 'YYYY"-Q"Q') WHERE workspace_id = ${ws.id} AND target_date IS NOT NULL`);
    return { days };
  });
}
