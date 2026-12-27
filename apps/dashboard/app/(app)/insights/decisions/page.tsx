import Link from "next/link";
import { sql } from "drizzle-orm";
import { Card, PageHead, StatusPill, type Status } from "@crumb/ui";
import { db } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { formatDate } from "@/lib/timefmt";
import { decisionLogOn } from "@/lib/workflow";
import { loadDecisions, LIMIT } from "@/lib/decisions";
import { DecisionFilters } from "./DecisionFilters";
import s from "../insights.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Decisions" };


export default async function DecisionLog(props: { searchParams?: Promise<Record<string, string | undefined>> }) {
  const searchParams = await props.searchParams;
  const { workspace } = await getActiveSession();
  const status = searchParams?.status ?? null;
  const owner = searchParams?.owner && /^[0-9a-f-]{36}$/i.test(searchParams.owner) ? searchParams.owner : null;
  const [rows, owners] = await Promise.all([
    loadDecisions(workspace.id, status, owner),
    db.execute(sql`select id, name from workspace_users where workspace_id = ${workspace.id} order by name`) as unknown as Promise<Array<{ id: string; name: string }>>,
  ]);
  const on = decisionLogOn(workspace.workflow);
  const qs = new URLSearchParams({ ...(status ? { status } : {}), ...(owner ? { owner } : {}) }).toString();
  return (
    <div className={s.page}>
      <PageHead crumb={<Link href="/insights?v=loop">Reports</Link>} title="Decisions" />
      <div className={s.reqHead}>
        <DecisionFilters status={status} owner={owner} owners={owners.map(o => ({ value: o.id, label: o.name }))} />
        <span className="text-sm muted">{rows.length}{rows.length === LIMIT ? "+" : ""} decisions</span>
        <a className={s.linkBtn} href={`/insights/decisions/export${qs ? `?${qs}` : ""}`}>Export CSV</a>
        {!on && <Link href="/settings/fields#reasons" className="btn sm" style={{ marginLeft: "auto", textDecoration: "none" }}>Ask for a reason</Link>}
      </div>
      <Card>
        {rows.length === 0 ? <div className="card-body"><p className="text-sm muted" style={{ margin: 0 }}>No decisions yet.</p></div> : (
          <div className={s.reqList}>
            {rows.map((r, i) => (
              <Link key={`${r.short_id}:${i}`} href={`/thread/${r.short_id}`} className={s.reqRow}>
                <span className="mono text-xs muted">{r.short_id}</span>
                <span className="fw-med truncate">{r.title}</span>
                {/* Most decisions are a yes: only a no or a pause gets the pill. */}
                <StatusPill status={r.to_status as Status} plain={r.to_status === "planned"} />
                <span className={s.reqMeta}>
                  {r.reason ? `“${r.reason}”` : "No reason given"} · {r.owner ?? "No owner"} · {r.account} · {formatDate(new Date(r.at))}
                </span>
              </Link>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
