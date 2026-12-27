import { may } from "@/lib/permissions";
import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { Card, CardHead, PageHead, Pill } from "@crumb/ui";
import { db, signalEvals } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { LinkedRows } from "@/components/LinkedRows";
import { accuracyReport } from "@/lib/signals/accuracy";
import { signalsAiReady } from "@/lib/signals/process";
import { LocalDate } from "@/components/LocalDate";
import { GoldUpload } from "./GoldUpload";
import s from "../topics.module.css";
import sig from "../../signals.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Topic accuracy" };

const pct = (x: number) => `${Math.round(x * 100)}%`;

export default async function Accuracy() {
  const { workspace, user } = await getActiveSession();
  const canEdit = may(user, "requests.edit");
  const [rep, evals] = await Promise.all([
    accuracyReport(workspace.id, 90),
    db.select({ id: signalEvals.id, name: signalEvals.name, status: signalEvals.status, result: signalEvals.result, error: signalEvals.error, createdAt: signalEvals.createdAt, version: signalEvals.taxonomyVersion })
      .from(signalEvals).where(eq(signalEvals.workspaceId, workspace.id)).orderBy(desc(signalEvals.createdAt)).limit(20),
  ]);
  const ai = signalsAiReady(workspace);
  return (
    <div className={sig.page}>
      <PageHead title="Topic accuracy" crumb={<Link href="/signals/topics">Topics</Link>}
        lede={`From your team's checks in the last ${rep.days} days. Topic tree version ${rep.version}.`}
        actions={canEdit && ai ? <Link className="btn sm primary" href="/signals/topics/review">Check topics</Link> : undefined} />
      <div className={sig.kpis}>
        <div className={sig.kpi}>
          <span className="eyebrow">Topic precision</span>
          <span className="serif">{rep.sample.ci ? pct(rep.sample.ci.p) : "—"}</span>
          <span className="text-xs muted">{rep.sample.ci ? `${rep.sample.right} of ${rep.sample.checked} checked were right. 95% range ${pct(rep.sample.ci.lo)} to ${pct(rep.sample.ci.hi)}.` : "No random checks yet."}</span>
        </div>
        <div className={sig.kpi}>
          <span className="eyebrow">Sentiment agreement</span>
          <span className="serif">{rep.sentiment.ci ? pct(rep.sentiment.ci.p) : "—"}</span>
          <span className="text-xs muted">{rep.sentiment.ci ? `${rep.sentiment.agree} of ${rep.sentiment.checked}. 95% range ${pct(rep.sentiment.ci.lo)} to ${pct(rep.sentiment.ci.hi)}.` : "No sentiment checks yet."}</span>
        </div>
        <div className={sig.kpi}>
          <span className="eyebrow">Corrections</span>
          <span className="serif">{rep.corrections.toLocaleString("en-US")}</span>
          <span className="text-xs muted">Feedback teammates moved on their own. Not in precision: people move the wrong ones more often.</span>
        </div>
      </div>
      <Card>
        <CardHead title="By topic" />
        {rep.topics.length === 0 ? <div className={s.note} style={{ borderTop: 0 }}>No checks yet.{canEdit && ai ? <> <Link href="/signals/topics/review">Check 20</Link> to see how Crumb AI does.</> : null}</div> : (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th scope="col">Topic</th><th scope="col" className={s.num}>Checked</th><th scope="col" className={s.num}>Right</th><th scope="col" className={s.num}>Precision</th><th scope="col" className={s.num}>Moved out</th><th scope="col" className={s.num}>Missed</th></tr></thead>
              <LinkedRows>
                {rep.topics.map(t => (
                  <tr key={`${t.id}-${t.name}`}>
                    <th scope="row">{t.id ? <Link href={`/signals/topics/${t.id}`} data-row-link>{t.name}</Link> : t.name}</th>
                    <td className={s.num}>{t.checked}</td><td className={s.num}>{t.right}</td>
                    <td className={s.num}>{t.checked ? pct(t.right / t.checked) : "—"}</td>
                    <td className={s.num}>{t.movedOut}</td><td className={s.num}>{t.missed}</td>
                  </tr>
                ))}
              </LinkedRows>
            </table>
          </div>
        )}
        <div className={s.note}>Moved out: Crumb AI put feedback here and a teammate moved it. Missed: a teammate put feedback here that Crumb AI had elsewhere or nowhere.</div>
      </Card>
      <Card>
        <CardHead title="Gold-set tests" />
        {evals.length > 0 && (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th scope="col">Test</th><th scope="col">Run</th><th scope="col" className={s.num}>Rows</th><th scope="col" className={s.num}>Topic right</th><th scope="col" className={s.num}>Sentiment right</th></tr></thead>
              <LinkedRows>
                {evals.map(e => (
                  <tr key={e.id}>
                    <th scope="row">{e.status === "done" ? <Link href={`/signals/topics/accuracy/${e.id}`} data-row-link>{e.name}</Link> : e.name}</th>
                    <td>{e.status === "done" ? <LocalDate at={e.createdAt} time="today" /> : e.status === "failed" ? <span title={e.error ?? ""}><Pill variant="rust">Failed</Pill> <span className="text-xs muted">{e.error}</span></span> : <Pill variant="amber">{e.status === "running" ? "Running" : "Queued"}</Pill>}</td>
                    <td className={s.num}>{e.result?.n ?? "—"}</td>
                    <td className={s.num}>{e.result?.topic.labeled ? pct(e.result.topic.correct / e.result.topic.labeled) : "—"}</td>
                    <td className={s.num}>{e.result?.sentiment.labeled ? pct(e.result.sentiment.correct / e.result.sentiment.labeled) : "—"}</td>
                  </tr>
                ))}
              </LinkedRows>
            </table>
          </div>
        )}
        {canEdit && ai ? <GoldUpload /> : evals.length === 0 && <div className={s.note} style={{ borderTop: 0 }}>{ai ? "An admin or PM can run a test with labeled examples." : "Tests run on Crumb Cloud with Crumb AI on."}</div>}
      </Card>
    </div>
  );
}
