import Link from "next/link";
import { Card, PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { crumbLog, type LogKind } from "@/lib/flow/log";
import { LocalDate } from "@/components/LocalDate";
import { LogFilter } from "./LogFilter";
import s from "../automation.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "What Crumb did · Automation" };

const KINDS: ReadonlySet<string> = new Set<LogKind>(["sent", "fix", "yes", "alert"]);

export default async function WhatCrumbDid(props: { searchParams?: Promise<{ show?: string }> }) {
  const searchParams = await props.searchParams;
  const { workspace } = await getActiveSession();
  const only = KINDS.has(searchParams?.show ?? "") ? (searchParams!.show as LogKind) : null;
  const rows = await crumbLog(workspace.id, only);
  return (
    <>
      <PageHead title="What Crumb did" actions={<LogFilter value={only ?? "all"} />} />
      <Card>
        {rows.length === 0 ? <div className="card-body"><p className="text-sm muted" style={{ margin: 0 }}>Nothing yet.</p></div> : rows.map(r => (
          <div key={r.key} className={`${s.log} row-open`}>
            <span className="text-xs muted"><LocalDate at={r.at} time="today" /></span>
            <div><Link href={r.href} className="row-go fw-med">{r.title}</Link><span className="text-xs muted">{r.why}</span></div>
          </div>
        ))}
      </Card>
    </>
  );
}
