import { getActiveSession } from "@/lib/server";
import { auditAs } from "@/lib/audit-server";
import { auditJson, listAudit } from "@/lib/audit";
import { isDemo } from "@/lib/demo";
import { can, may } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";

export const dynamic = "force-dynamic";

const csv = (v: unknown) => {
  const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The whole security log, oldest first, as CSV or NDJSON. Admins only. */
export async function GET(req: Request) {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "security.manage")) return new Response("Forbidden", { status: 403 });
  if (!can(await permsFor(user), "data.export")) return new Response("Your role cannot export data.", { status: 403 });
  const format = new URL(req.url).searchParams.get("format") === "ndjson" ? "ndjson" : "csv";
  if (!isDemo(workspace)) await auditAs(workspace.id, user, { action: "audit.exported", meta: { format } });

  const out: string[] = format === "csv"
    ? ["seq,at,action,actor_type,actor_id,actor,target_type,target_id,target,meta,ip,user_agent,prev_hash,hash"]
    : [];
  for (let after = 0; ; ) {
    const rows = await listAudit(workspace.id, { afterSeq: after, limit: 1000 });
    for (const e of rows) {
      if (format === "ndjson") out.push(JSON.stringify(auditJson(e)));
      else out.push([e.seq, e.at.toISOString(), e.action, e.actorType, e.actorId, e.actorLabel, e.targetType, e.targetId, e.targetLabel, e.meta, e.ip, e.userAgent, e.prevHash, e.hash].map(csv).join(","));
    }
    if (rows.length < 1000) break;
    after = rows[rows.length - 1]!.seq;
  }
  const date = new Date().toISOString().slice(0, 10);
  return new Response(out.join("\n") + "\n", {
    headers: {
      "content-type": format === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson",
      "content-disposition": `attachment; filename="${workspace.slug}-security-log-${date}.${format}"`,
    },
  });
}
