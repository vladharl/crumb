import Link from "next/link";
import { Card, CardHead, Pill } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { listAudit, verifyChain } from "@/lib/audit";
import { auditLabel, isAuditAction } from "@/lib/audit-catalog";
import { LogControls } from "./LogControls";
import { can, may } from "@/lib/permissions";
import { getPerms } from "@/lib/permissions-server";

export const dynamic = "force-dynamic";
export const metadata = { title: "Security log · Settings" };

const PAGE = 50;

function when(d: Date) {
  return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" }) + " UTC";
}

/** A short plain reading of an event's details. */
function details(meta: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(meta ?? {})) {
    if (v === null || v === undefined || k === "query") continue;
    if (k === "from" && "to" in meta && typeof v !== "object") { parts.push(`${v} → ${String(meta.to)}`); continue; }
    if (k === "to" && "from" in meta && typeof v !== "object") continue;
    parts.push(`${k.replace(/_/g, " ")}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
  }
  return parts.join(" · ");
}

export default async function SecurityLogPage(props: { searchParams?: Promise<Record<string, string | undefined>> }) {
  const searchParams = await props.searchParams;
  const { workspace, user } = await getActiveSession();
  if (!may(user, "security.manage")) {
    return <Card><div className="card-body"><p className="text-sm muted" style={{ margin: 0 }}>Your role can't read the security log.</p></div></Card>;
  }
  const action = searchParams?.action && isAuditAction(searchParams.action) ? searchParams.action : null;
  const before = Number(searchParams?.before) > 0 ? Number(searchParams!.before) : undefined;
  const [rows, chain] = await Promise.all([
    listAudit(workspace.id, { beforeSeq: before, limit: PAGE + 1, action }),
    verifyChain(workspace.id),
  ]);
  const page = rows.slice(0, PAGE);
  const older = rows.length > PAGE ? page[page.length - 1]!.seq : null;
  const cell = { padding: "10px 14px", borderTop: "1px solid var(--line, #e7e6e1)", verticalAlign: "top" as const, textAlign: "left" as const };

  return (
    <>
      <Card>
        <CardHead
          title="Security log"
          after={chain.ok
            ? <Pill ring>Chain intact · {chain.count.toLocaleString("en-US")} {chain.count === 1 ? "entry" : "entries"}</Pill>
            : <Pill ring style={{ color: "var(--danger, #b42318)" }}>Chain broken at #{chain.brokenAt}</Pill>}
        />
        <div className="card-body col" style={{ gap: 12, padding: 0 }}>
          <div className="row" style={{ padding: "12px 14px 0", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <p className="text-sm muted" style={{ margin: 0 }}>
              Sign-ins, roles, API keys, webhooks, fields, imports and exports. Entries can&apos;t be edited or deleted, and each one is sealed to the one before it.
            </p>
            <LogControls action={action} canExport={can(await getPerms(), "data.export")} />
          </div>
          {page.length === 0 ? (
            <p className="text-sm muted" style={{ margin: 0, padding: "0 14px 14px" }}>Nothing logged yet.</p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="text-sm" style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr className="eyebrow"><th style={cell}>#</th><th style={cell}>When</th><th style={cell}>Who</th><th style={cell}>What</th><th style={cell}>Details</th><th style={cell}>IP</th></tr>
                </thead>
                <tbody>
                  {page.map((e) => (
                    <tr key={e.id}>
                      <td style={cell} className="mono muted text-2xs">{e.seq}</td>
                      <td style={{ ...cell, whiteSpace: "nowrap" }} className="muted">{when(e.at)}</td>
                      <td style={cell}>{e.actorLabel}{e.actorType !== "user" && <span className="muted"> ({e.actorType === "api_key" ? "API key" : "system"})</span>}</td>
                      <td style={cell}><span className="fw-med">{auditLabel(e.action)}</span>{e.targetLabel && <span className="muted"> · {e.targetLabel}</span>}</td>
                      <td style={cell} className="muted">{details(e.meta)}</td>
                      <td style={cell} className="mono muted text-2xs">{e.ip ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(older || before) && (
            <div className="row" style={{ gap: 14, padding: "0 14px 14px" }}>
              {before && <Link href={`/settings/security-log${action ? `?action=${action}` : ""}`} className="text-sm">Newest</Link>}
              {older && <Link href={`/settings/security-log?before=${older}${action ? `&action=${action}` : ""}`} className="text-sm">Older</Link>}
            </div>
          )}
        </div>
      </Card>
      <Card>
        <CardHead title="Send to your SIEM" />
        <div className="card-body col" style={{ gap: 8 }}>
          <p className="text-sm" style={{ margin: 0 }}>
            <b>Push:</b> add a <Link href="/settings/webhooks">webhook</Link> for &ldquo;Security log entry&rdquo;. Each entry is posted, signed, as it happens. This fits Splunk HTTP Event Collector, Datadog, Sumo Logic or an S3 relay.
          </p>
          <p className="text-sm" style={{ margin: 0 }}>
            <b>Pull:</b> <code>GET /api/v1/audit-events?after_seq=N</code> with an admin&apos;s <Link href="/settings/api-keys">API key</Link> returns entries in order. Your collector keeps the last <code>seq</code>, so a missed push is never lost.
          </p>
          <p className="text-sm muted" style={{ margin: 0 }}>Entries are kept for at least 6 years.</p>
        </div>
      </Card>
    </>
  );
}
