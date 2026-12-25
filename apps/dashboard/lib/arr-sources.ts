import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@crumb/db";

// Where an account's ARR came from (accounts.arr_source), and which source
// may replace which. Higher rank wins; an account with no ARR yet (0) takes
// any source. A source never overwrites a higher-ranked one:
//   manual    a PM typed it, or a CSV/API import set it
//   crm       HubSpot or Salesforce, from the field an admin picked
//   stripe    the workspace's own Stripe, from active subscriptions
//   import    an AI assistant loaded it over MCP (from HubSpot, a sheet…), so a
//             connection made later takes over
//   token     the `arr` claim in the widget's signed identity token
//   intercom  Intercom's company monthly_spend × 12
export const ARR_SOURCES = ["manual", "crm", "stripe", "import", "token", "intercom"] as const;
export type ArrSource = (typeof ARR_SOURCES)[number];

const RANK: Record<ArrSource, number> = { manual: 5, crm: 4, stripe: 3, import: 2, token: 1, intercom: 0 };

export function isArrSource(s: string): s is ArrSource {
  return (ARR_SOURCES as readonly string[]).includes(s);
}

// True when `incoming` may set the ARR of an account whose ARR is
// `currentCents` from `current`. Unknown stored values count as manual.
export function arrSourceMayReplace(incoming: ArrSource, current: string, currentCents: number): boolean {
  if (currentCents <= 0) return true;
  return RANK[incoming] >= (isArrSource(current) ? RANK[current] : RANK.manual);
}

// The sources `incoming` may overwrite when the account already has ARR.
export function replaceableBy(incoming: ArrSource): ArrSource[] {
  return ARR_SOURCES.filter((s) => RANK[s] <= RANK[incoming]);
}

// The small label beside the ARR pill. Manual ARR has none.
export function arrSourceLabel(source: string, crmProvider: string | null): string | null {
  switch (source) {
    case "crm": return crmProvider === "salesforce" ? "from Salesforce" : crmProvider === "hubspot" ? "from HubSpot" : crmProvider === "crumb" ? "from Crumb billing" : "from your CRM";
    case "stripe": return "from Stripe";
    case "import": return "imported";
    case "token": return "from your app";
    case "intercom": return "from Intercom";
    default: return null;
  }
}

// Writes ARR from one source to many accounts in one statement, keeping the
// ranking above. With clearMissing, accounts this source filled before but
// that are not in `values` now drop to 0 (a cancelled subscription), unless a
// higher source has taken them over since. Returns how many accounts changed.
export async function writeArr(
  workspaceId: string,
  source: Exclude<ArrSource, "manual" | "crm">,
  values: Map<string, number>,
  opts: { clearMissing?: boolean } = {},
): Promise<number> {
  let changed = 0;
  const lower = sql.join(replaceableBy(source).map((s) => sql`${s}`), sql`, `);
  if (values.size > 0) {
    const rows = sql.join([...values].map(([id, cents]) => sql`(${id}::uuid, ${Math.max(0, Math.round(cents))}::bigint)`), sql`, `);
    const r = (await db.execute(sql`
      UPDATE accounts a SET arr_cents = v.cents, arr_source = ${source}
      FROM (VALUES ${rows}) AS v(id, cents)
      WHERE a.id = v.id AND a.workspace_id = ${workspaceId}
        AND (a.arr_cents = 0 OR a.arr_source IN (${lower}))
        AND NOT (a.arr_cents = v.cents AND a.arr_source = ${source})
      RETURNING a.id`)) as unknown as unknown[];
    changed += r.length;
  }
  if (opts.clearMissing) {
    const keep = [...values.keys()];
    const r = (await db.execute(sql`
      UPDATE accounts SET arr_cents = 0
      WHERE workspace_id = ${workspaceId} AND arr_source = ${source} AND arr_cents <> 0
        ${keep.length ? sql`AND id NOT IN (${sql.join(keep.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``}
      RETURNING id`)) as unknown as unknown[];
    changed += r.length;
  }
  return changed;
}
