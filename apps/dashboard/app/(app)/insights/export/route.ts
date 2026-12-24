import { sql } from "drizzle-orm";
import { db } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { auditAs } from "@/lib/audit-server";
import { isDemo } from "@/lib/demo";
import { can } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";
import { accountRiskSignals } from "@/lib/insights/churn";
import { loopOpenSql } from "@/lib/loop-sql";
import type { Workspace } from "@crumb/db";
import { parseScope } from "@/lib/insights/scope";
import { filtersSql, inRange, GROUP_ARR, GROUP_REACH } from "@/lib/insights/scope-sql";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Customers write titles and account names, so a leading = + - @ (a formula
// in a spreadsheet) gets a ' in front of it, which spreadsheets show as text.
function csv(raw: string): string {
  const v = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

// QBR metrics export — one row per account with feedback counts, ARR (+ source),
// AI sentiment, and churn-risk level. Drives spreadsheet-based QBR prep. Counts
// match the QBR report: unmerged items only, open = not closed (Set aside included).
export async function GET(req: Request) {
  const { workspace, user } = await requireSession();
  const perms = await permsFor(user);
  if (!can(perms, "data.export")) return new Response("Your role cannot export data.", { status: 403 });
  // A role that may not see ARR gets the export with the ARR columns empty.
  const hideArr = !can(perms, "arr.view");
  const ws = workspace.id;
  const url = new URL(req.url);
  const what = url.searchParams.get("what") === "items" ? "insights_requests" : "qbr_metrics";
  if (!isDemo(workspace)) await auditAs(ws, user, { action: "data.exported", target: { type: "export", label: what === "qbr_metrics" ? "Customer metrics (CSV)" : "Requests from Reports (CSV)" }, meta: { query: url.search.slice(0, 500) } });
  if (what === "insights_requests") return exportItems(workspace, user.id, url.searchParams, hideArr);

  const rows = (await db.execute(sql`
    select a.id as id, a.name as name, a.arr_cents as arr_cents, a.arr_source as arr_source,
      count(i.id) as total,
      count(i.id) filter (where ${loopOpenSql(sql`i.status`)}) as open,
      count(i.id) filter (where i.status = 'shipped') as shipped
    from accounts a left join (select distinct g.account_id, coalesce(g.merged_into_id, g.id) as id from items g where g.workspace_id = ${ws}::uuid) mine on mine.account_id = a.id
    left join items i on i.id = mine.id
    where a.workspace_id = ${ws}::uuid
    group by a.id, a.name, a.arr_cents, a.arr_source
    order by ${hideArr ? sql`a.name` : sql`a.arr_cents desc`}
  `)) as unknown as Array<{
    id: string; name: string; arr_cents: number | string; arr_source: string;
    total: number | string; open: number | string; shipped: number | string;
  }>;

  const signals = await accountRiskSignals(ws);
  const riskBy = new Map(signals.map(s => [s.accountId, s]));

  const lines = ["account_name,arr_usd,arr_source,total_feedback,open,shipped,avg_sentiment,risk_level"];
  for (const r of rows) {
    const risk = riskBy.get(r.id);
    lines.push([
      csv(r.name),
      hideArr ? "" : String(Math.round(Number(r.arr_cents) / 100)),
      hideArr ? "" : csv(r.arr_source ?? ""),
      String(Number(r.total)),
      String(Number(r.open)),
      String(Number(r.shipped)),
      risk?.avgSentiment != null ? risk.avgSentiment.toFixed(3) : "",
      risk?.riskLevel ?? "",
    ].join(","));
  }
  const body = lines.join("\n") + "\n";

  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${workspace.slug}-qbr-metrics.csv"`,
    },
  });
}

// "Export this view": one row per request in the Insights scope (filters and
// date range on when it came in), with the ARR and accounts behind it.
async function exportItems(workspace: Workspace, me: string, params: URLSearchParams, hideArr: boolean): Promise<Response> {
  const scope = parseScope(Object.fromEntries(params));
  if (hideArr) scope.tier = null;
  const rows = (await db.execute(sql`
    select i.short_id, i.title, i.type, i.status, coalesce(i.source, 'native') as source, a.name as account,
      a.arr_cents as account_arr, ${GROUP_ARR} as group_arr, ${GROUP_REACH} as reach,
      to_char(i.created_at, 'YYYY-MM-DD') as created,
      (select to_char(min(e.at), 'YYYY-MM-DD') from status_events e where e.item_id = i.id and e.to_status = 'shipped') as shipped,
      (select to_char(min(r.created_at), 'YYYY-MM-DD') from replies r where r.item_id = i.id and r.workspace_user_id is not null and r.internal = false) as first_reply,
      (select string_agg(t.name, '; ' order by t.name) from item_tags it join tags t on t.id = it.tag_id where it.item_id = i.id) as tags
    from items i join accounts a on a.id = i.account_id
    where ${filtersSql(workspace.id, scope, me)} and ${inRange(sql`i.created_at`, scope.range.since, scope.range.until)}
    order by i.created_at desc limit 20000
  `)) as unknown as Array<Record<string, string | number | null>>;
  const cols = ["short_id", "title", "type", "status", "source", "account", "account_arr", "group_arr", "reach", "created", "first_reply", "shipped", "tags"] as const;
  const head = "id,title,type,status,source,account,account_arr_usd,arr_behind_usd,accounts_behind,created,first_reply,shipped,tags";
  const cell = (k: (typeof cols)[number], v: string | number | null) =>
    k === "account_arr" || k === "group_arr" ? (hideArr ? "" : String(Math.round(Number(v ?? 0) / 100))) : csv(String(v ?? ""));
  const body = [head, ...rows.map(r => cols.map(k => cell(k, r[k])).join(","))].join("\n") + "\n";
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${workspace.slug}-insights-requests.csv"`,
    },
  });
}
