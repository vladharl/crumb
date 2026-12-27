import { may } from "@/lib/permissions";
import Link from "next/link";
import { Card, PageHead, Pill } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { parseSignalScope, signalQuery } from "@/lib/signals/scope";
import { signalOptions } from "@/lib/signals/query";
import { topicTable, type TopicRow } from "@/lib/signals/topic-query";
import { signalsAiReady } from "@/lib/signals/process";
import { SignalsToolbar } from "../SignalsToolbar";
import { Change, Sentiment } from "./Sentiment";
import { AddTopic } from "./AddTopic";
import s from "./topics.module.css";
import sig from "../signals.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Topics" };

function Row({ r, sub, q, noBefore }: { r: TopicRow; sub?: boolean; q: string; noBefore: boolean }) {
  return (
    <div className={`${s.row} ${sub ? s.sub : ""} row-open`}>
      <div className={s.name}>
        <Link href={`/signals/topics/${r.id}${q}`} className="row-go">{r.name}</Link>
        {r.status === "emerging" && <Pill variant="amber">Emerging</Pill>}
      </div>
      <span className={s.num}>{r.cur.toLocaleString("en-US")}</span>
      <span className={s.num}><Change cur={r.cur} prev={r.prev} significant={r.significant} sentiment={r.sentiment} noBefore={noBefore} /></span>
      <Sentiment v={r.sentiment} />
      <span className={s.num}>{r.cur ? `${Math.round((r.negative / r.cur) * 100)}%` : "—"}</span>
    </div>
  );
}

export default async function Topics(props: { searchParams?: Promise<Record<string, string | undefined>> }) {
  const searchParams = await props.searchParams;
  const { workspace, user } = await getActiveSession();
  const scope = { ...parseSignalScope(searchParams ?? {}), topic: null };
  const [table, options, ai] = await Promise.all([
    topicTable(workspace.id, scope), signalOptions(workspace.id, scope), signalsAiReady(workspace),
  ]);
  const query = signalQuery(scope);
  const canEdit = may(user, "requests.edit");
  const parents = table.rows.map(r => ({ id: r.id, name: r.name }));
  const emerging = table.rows.flatMap(r => [r, ...r.children]).filter(r => r.status === "emerging").length;
  return (
    <div className={sig.page}>
      <PageHead title="Topics" crumb={<Link href={`/signals${query}`}>All feedback</Link>}
        actions={<>
          <Link className="btn sm ghost" href="/signals/topics/accuracy">Accuracy</Link>
          <Link className="btn sm ghost" href="/signals/topics/history">Changes</Link>
          {canEdit && <AddTopic parents={parents} />}
        </>} />
      <SignalsToolbar path="/signals/topics" query={query.slice(1)} options={{ ...options, topics: [] }} resultCount={table.total} />
      {!ai && (
        <Card><div className={s.note} style={{ borderTop: 0 }}>
          {process.env.NEXT_PUBLIC_CRUMB_EDITION !== "cloud"
            ? "Topics and sentiment run on Crumb Cloud. Self-hosted Crumb keeps all feedback and its counts."
            : "Crumb AI is off for this workspace, so new feedback is not sorted into topics. An admin can turn it on in Settings."}
        </div></Card>
      )}
      <Card>
        {table.rows.length === 0 ? (
          <div className={s.note} style={{ borderTop: 0 }}>
            {ai ? "No topics yet. Crumb finds them once about 50 pieces of feedback have come in, or you can add your own." : "No topics yet."}
          </div>
        ) : (
          <div className={s.tree} role="table" aria-label="Topics">
            <div className={s.head} role="row">
              <span>Topic</span><span className={s.num}>Feedback</span><span className={s.num}>Change</span><span>Sentiment</span><span className={s.num}>Negative</span>
            </div>
            {table.rows.map(r => (
              <div key={r.id} role="rowgroup">
                <Row r={r} q={query} noBefore={!table.prevTotal} />
                {r.children.map(c => <Row key={c.id} r={c} sub q={query} noBefore={!table.prevTotal} />)}
              </div>
            ))}
          </div>
        )}
        {table.total > 0 && (
          <div className={s.note}>
            {table.unsorted
              ? <><Link href={`/signals${signalQuery(scope, { topic: "none" })}`}>{table.unsorted.toLocaleString("en-US")} of {table.total.toLocaleString("en-US")}</Link> fit no topic yet.</>
              : "All feedback in this view is in a topic."}
            {emerging > 0 && <> {emerging} {emerging === 1 ? "topic is" : "topics are"} new: Crumb found {emerging === 1 ? "it" : "them"} in the last 14 days.</>}
            {table.prevTotal ? " Change marked • is more than chance would explain." : " Change shows once the period before has feedback."}
          </div>
        )}
      </Card>
    </div>
  );
}
