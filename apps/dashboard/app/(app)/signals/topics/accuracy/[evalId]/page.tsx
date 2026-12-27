import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { Card, CardHead, PageHead } from "@crumb/ui";
import { db, signalEvals } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { LocalDate } from "@/components/LocalDate";
import s from "../../topics.module.css";
import sig from "../../../signals.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Gold-set test" };

const pct = (x: number) => `${Math.round(x * 100)}%`;
const f1 = (tp: number, fp: number, fn: number) => (tp ? (2 * tp) / (2 * tp + fp + fn) : 0);

export default async function EvalPage(props: { params: Promise<{ evalId: string }> }) {
  const params = await props.params;
  const { workspace } = await getActiveSession();
  if (!/^[0-9a-f-]{36}$/i.test(params.evalId)) notFound();
  const [e] = await db.select().from(signalEvals).where(and(eq(signalEvals.id, params.evalId), eq(signalEvals.workspaceId, workspace.id))).limit(1);
  if (!e || e.status !== "done" || !e.result) notFound();
  const r = e.result;
  // Best balance: the most rows placed right. On a tie, the floor in use, else the stricter floor.
  const score = (x: { precision: number; coverage: number }) => Math.round(x.precision * x.coverage * 1000);
  const top = Math.max(...r.sweep.map(score));
  const best = r.sweep.find(x => x.placeMin === r.placeMin && score(x) === top) ?? [...r.sweep].reverse().find(x => score(x) === top);
  return (
    <div className={sig.page}>
      <PageHead title={e.name} crumb={<Link href="/signals/topics/accuracy">Accuracy</Link>}
        lede={<>{r.n.toLocaleString("en-US")} rows, run <LocalDate at={e.finishedAt ?? e.createdAt} time="today" /> against topic tree version {e.taxonomyVersion}, model {r.model}, placement floor {r.placeMin.toFixed(2)}.</>} />
      <div className={sig.kpis}>
        <div className={sig.kpi}><span className="eyebrow">Topic right</span>
          <span className="serif">{r.topic.labeled ? pct(r.topic.correct / r.topic.labeled) : "—"}</span>
          <span className="text-xs muted">{r.topic.correct} of {r.topic.labeled} labeled rows. {r.topic.abstained} put in no topic.</span></div>
        <div className={sig.kpi}><span className="eyebrow">Sentiment right</span>
          <span className="serif">{r.sentiment.labeled ? pct(r.sentiment.correct / r.sentiment.labeled) : "—"}</span>
          <span className="text-xs muted">{r.sentiment.labeled ? `${r.sentiment.correct} of ${r.sentiment.labeled}, as negative, mixed or positive` : "No sentiment labels in this file"}</span></div>
      </div>
      <Card>
        <CardHead title="By topic" />
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead><tr><th scope="col">Topic</th><th scope="col" className={s.num}>Precision</th><th scope="col" className={s.num}>Recall</th><th scope="col" className={s.num}>F1</th><th scope="col" className={s.num}>Right</th><th scope="col" className={s.num}>Wrongly in</th><th scope="col" className={s.num}>Missed</th></tr></thead>
            <tbody>
              {r.topic.perTopic.map(t => (
                <tr key={t.name}>
                  <th scope="row">{t.name}</th>
                  <td className={s.num}>{t.tp + t.fp ? pct(t.tp / (t.tp + t.fp)) : "—"}</td>
                  <td className={s.num}>{t.tp + t.fn ? pct(t.tp / (t.tp + t.fn)) : "—"}</td>
                  <td className={s.num}>{pct(f1(t.tp, t.fp, t.fn))}</td>
                  <td className={s.num}>{t.tp}</td><td className={s.num}>{t.fp}</td><td className={s.num}>{t.fn}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className={s.note}>A label names a topic or its parent. A label with no matching topic counts as missed: add the topic, then run the test again.</div>
      </Card>
      <Card>
        <CardHead title="Placement floor" after={<span className="text-xs muted">How close feedback must be to a topic to go in it</span>} />
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead><tr><th scope="col">Floor</th><th scope="col" className={s.num}>Precision</th><th scope="col" className={s.num}>Placed</th></tr></thead>
            <tbody>
              {r.sweep.map(x => (
                <tr key={x.placeMin} className={x.placeMin === r.placeMin ? s.current : undefined}>
                  <th scope="row">{x.placeMin.toFixed(2)}{x.placeMin === r.placeMin ? " (in use)" : ""}{x === best && x.placeMin !== r.placeMin ? " (best balance)" : ""}</th>
                  <td className={s.num}>{pct(x.precision)}</td><td className={s.num}>{pct(x.coverage)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {r.topic.confusion.length > 0 && (
        <Card>
          <CardHead title="Most common mix-ups" />
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th scope="col">Labeled</th><th scope="col">Crumb AI said</th><th scope="col" className={s.num}>Rows</th></tr></thead>
              <tbody>{r.topic.confusion.map(c => <tr key={`${c.expected}|${c.got}`}><th scope="row">{c.expected}</th><td>{c.got}</td><td className={s.num}>{c.n}</td></tr>)}</tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
