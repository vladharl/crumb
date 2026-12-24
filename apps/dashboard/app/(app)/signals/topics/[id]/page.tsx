import { may } from "@/lib/permissions";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { Card, CardHead, PageHead, Pill } from "@crumb/ui";
import { db, signalTopics } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { parseSignalScope, signalQuery, langLabel } from "@/lib/signals/scope";
import { listSignals, signalOptions } from "@/lib/signals/query";
import { topicDetail, topicTable, type Split } from "@/lib/signals/topic-query";
import { sourceLabel } from "@/lib/signals/types";
import { SignalsToolbar } from "../../SignalsToolbar";
import { SignalList } from "../../SignalList";
import { Change, Sentiment } from "../Sentiment";
import { TopicEditor } from "./TopicEditor";
import s from "../topics.module.css";
import sig from "../../signals.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Topic" };

const UUID = /^[0-9a-f-]{36}$/i;

function SplitList({ title, rows, label }: { title: string; rows: Split[]; label: (v: string) => string }) {
  return (
    <Card>
      <CardHead title={title} />
      {rows.length === 0 ? <div className={s.note} style={{ borderTop: 0 }}>None recorded.</div> : (
        <ul className={s.split}>
          {rows.map(r => <li key={r.v}><span>{label(r.v)}</span><span className={s.num}>{r.n}</span><Sentiment v={r.sent} /></li>)}
        </ul>
      )}
    </Card>
  );
}

export default async function TopicPage(
  props: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | undefined>> }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const { workspace, user } = await getActiveSession();
  if (!UUID.test(params.id)) notFound();
  const [topic] = await db.select().from(signalTopics).where(and(eq(signalTopics.id, params.id), eq(signalTopics.workspaceId, workspace.id))).limit(1);
  if (!topic || topic.status === "retired") notFound();
  const scope = { ...parseSignalScope(searchParams ?? {}), topic: topic.id };
  const [table, options] = await Promise.all([topicTable(workspace.id, scope), signalOptions(workspace.id, scope)]);
  const all = table.rows.flatMap(r => [r, ...r.children]);
  const row = all.find(r => r.id === topic.id);
  const parent = topic.parentId ? all.find(r => r.id === topic.parentId) : undefined;
  const children = row?.children ?? [];
  const ids = [topic.id, ...children.map(c => c.id)];
  const [detail, examples] = await Promise.all([
    topicDetail(workspace.id, scope, ids),
    listSignals(workspace.id, scope, 30),
  ]);
  const canEdit = may(user, "requests.edit");
  const query = signalQuery({ ...scope, topic: null });
  const max = Math.max(1, ...detail.weeks.map(w => w.n));
  const tone = (v: number | null) => v == null ? "var(--hair-strong)" : v <= -0.25 ? "var(--rust)" : v >= 0.25 ? "var(--green)" : "var(--accent)";
  return (
    <div className={sig.page}>
      <PageHead
        crumb={<><Link href={`/signals/topics${query}`}>Topics</Link>{parent && <> › <Link href={`/signals/topics/${parent.id}${query}`}>{parent.name}</Link></>}</>}
        title={<>{topic.name} {topic.status === "emerging" && <Pill variant="amber">Emerging</Pill>}</>}
        lede={topic.description ?? (topic.origin === "ai" ? "Crumb found this topic in your feedback." : undefined)} />
      <SignalsToolbar path={`/signals/topics/${topic.id}`} query={signalQuery({ ...scope, topic: null }).slice(1)} options={{ ...options, topics: [] }} resultCount={row?.cur ?? 0} />
      <div className={sig.kpis}>
        <div className={sig.kpi}><span className="eyebrow">Feedback</span><span className="serif">{(row?.cur ?? 0).toLocaleString("en-US")}</span>
          <span className="text-xs muted">{row ? <Change cur={row.cur} prev={row.prev} significant={row.significant} sentiment={row.sentiment} noBefore={!table.prevTotal} /> : null} on the period before</span></div>
        <div className={sig.kpi}><span className="eyebrow">Sentiment</span><Sentiment v={row?.sentiment ?? null} />
          <span className="text-xs muted">{row?.cur ? `${Math.round((row.negative / row.cur) * 100)}% negative` : "nothing in this view"}</span></div>
        <div className={sig.kpi}><span className="eyebrow">Share of feedback</span><span className="serif">{table.total ? `${Math.round(((row?.cur ?? 0) / table.total) * 100)}%` : "—"}</span>
          <span className="text-xs muted">of {table.total.toLocaleString("en-US")} in this view</span></div>
      </div>
      {canEdit && (
        <Card>
          <TopicEditor
            topic={{ id: topic.id, name: topic.name, description: topic.description, parentId: topic.parentId, status: topic.status, hasChildren: children.length > 0 }}
            parents={table.rows.filter(r => r.id !== topic.id).map(r => ({ id: r.id, name: r.name }))}
            others={options.topics.filter(o => o.id !== topic.id && !children.some(c => c.id === o.id))} />
        </Card>
      )}
      {detail.weeks.length > 1 && (
        <Card>
          <CardHead title="By week" after={<span className="text-xs muted">Bar color is the week&apos;s sentiment</span>} />
          <div className={s.weeks} aria-hidden>
            {detail.weeks.map(w => (
              <div key={w.wk} className={s.week} title={`Week of ${w.wk}: ${w.n}`}>
                <div className={s.weekBar} style={{ height: `${Math.max(4, (w.n / max) * 100)}%`, background: tone(w.sent) }} />
              </div>
            ))}
          </div>
          <div className={s.weekLabels}><span>{detail.weeks[0]!.wk}</span><span>{detail.weeks[detail.weeks.length - 1]!.wk}</span></div>
        </Card>
      )}
      {children.length > 0 && (
        <Card>
          <CardHead title="Sub-topics" />
          <div className={s.tree}>
            {children.map(c => (
              <div key={c.id} className={s.row}>
                <div className={s.name}><Link href={`/signals/topics/${c.id}${query}`}>{c.name}</Link>{c.status === "emerging" && <Pill variant="amber">Emerging</Pill>}</div>
                <span className={s.num}>{c.cur}</span>
                <span className={s.num}><Change cur={c.cur} prev={c.prev} significant={c.significant} sentiment={c.sentiment} noBefore={!table.prevTotal} /></span>
                <Sentiment v={c.sentiment} />
                <span className={s.num}>{c.cur ? `${Math.round((c.negative / c.cur) * 100)}%` : "—"}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
      <div className={s.splits}>
        <SplitList title="App version" rows={detail.versions} label={v => v === "—" ? "Unknown" : v} />
        <SplitList title="Language" rows={detail.langs} label={v => v === "—" ? "Unknown" : langLabel(v)} />
        <SplitList title="Source" rows={detail.kinds} label={sourceLabel} />
      </div>
      <Card>
        <CardHead title="Feedback" after={<Link className="text-sm link-quiet" href={`/signals${signalQuery(scope)}`}>See all</Link>} />
        {examples.length === 0 ? <div className={s.note} style={{ borderTop: 0 }}>Nothing in this view.</div>
          : <SignalList rows={examples} topics={canEdit ? options.topics : undefined} />}
      </Card>
    </div>
  );
}
