import { requireSession } from "@/lib/auth";
import { auditAs } from "@/lib/audit-server";
import { isDemo } from "@/lib/demo";
import { can } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";
import { csvCell, loadDecisions } from "@/lib/decisions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const csvRow = (cells: string[]) => cells.map(csvCell).join(",");

// The decision log as CSV: one row per accepted, parked or declined move.
export async function GET(req: Request) {
  const { workspace, user } = await requireSession();
  if (!can(await permsFor(user), "data.export")) return new Response("Your role cannot export data.", { status: 403 });
  const url = new URL(req.url);
  const owner = url.searchParams.get("owner");
  if (!isDemo(workspace)) await auditAs(workspace.id, user, { action: "data.exported", target: { type: "export", label: "Decision log (CSV)" }, meta: { query: url.search.slice(0, 500) } });
  const rows = await loadDecisions(workspace.id, url.searchParams.get("status"), owner && /^[0-9a-f-]{36}$/i.test(owner) ? owner : null, 10_000);
  const lines = [csvRow(["request", "title", "decision", "reason", "owner", "moved_by", "account", "at"])];
  for (const r of rows) lines.push(csvRow([r.short_id, r.title, r.to_status, r.reason ?? "", r.owner ?? "", r.by ?? "", r.account, new Date(r.at).toISOString()]));
  return new Response(lines.join("\n") + "\n", {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="decision-log.csv"` },
  });
}
