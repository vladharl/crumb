import { may } from "@/lib/permissions";
import Link from "next/link";
import { and, desc, eq } from "drizzle-orm";
import { db, items } from "@crumb/db";
import { Card, PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { parseSignalScope, signalQuery } from "@/lib/signals/scope";
import { listSignals, signalOptions, signalSummary } from "@/lib/signals/query";
import { sourceLabel } from "@/lib/signals/types";
import { loadUnsorted } from "@/lib/signals/evidence";
import { loopOpenSql, notMergedSql } from "@/lib/loop-sql";
import { NotSorted } from "../inbox/NotSorted";
import { SortStrip } from "../inbox/SortStrip";
import { SignalsToolbar } from "./SignalsToolbar";
import { SignalList } from "./SignalList";
import s from "./signals.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "All feedback" };

const PAGE = 50;

function change(cur: number, prev: number): string {
  if (!prev) return cur ? "new this period" : "none before";
  const pct = Math.round(((cur - prev) / prev) * 100);
  return `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct)}% on the period before`;
}

export default async function Signals(props: { searchParams?: Promise<Record<string, string | undefined>> }) {
  const searchParams = await props.searchParams;
  const { workspace, user } = await getActiveSession();
  const scope = parseSignalScope(searchParams ?? {});
  const shown = Math.min(Math.max(Number(searchParams?.n) || PAGE, PAGE), 500);
  const [summary, options, rows, unsorted, requests] = await Promise.all([
    signalSummary(workspace.id, scope),
    signalOptions(workspace.id, scope),
    listSignals(workspace.id, scope, shown + 1),
    loadUnsorted(workspace.id),
    db.select({ shortId: items.shortId, title: items.title }).from(items)
      .where(and(eq(items.workspaceId, workspace.id), loopOpenSql(items.status), notMergedSql(items.mergedIntoId)))
      .orderBy(desc(items.createdAt)),
  ]);
  const query = signalQuery(scope).slice(1);
  const max = Math.max(1, ...summary.byDay.map(d => d.n));
  const fmt = (n: number) => n.toLocaleString("en-US");
  return (
    <div className={s.page}>
      <PageHead title="All feedback" crumb="Reports" />
      <SignalsToolbar path="/signals" query={query} options={options} resultCount={summary.total} />
      <div className={s.kpis}>
        <div className={s.kpi}>
          <span className="eyebrow">Feedback</span>
          <span className="serif">{fmt(summary.total)}</span>
          <span className="text-xs muted">{change(summary.total, summary.prev)}</span>
          {summary.byDay.length > 1 && (
            <div className={s.bars} aria-hidden>{summary.byDay.map(d => <span key={d.day} className={s.bar} style={{ height: `${Math.max(4, (d.n / max) * 100)}%` }} title={`${d.day}: ${d.n}`} />)}</div>
          )}
        </div>
        <div className={s.kpi}>
          <span className="eyebrow">Average rating</span>
          <span className="serif">{summary.avgRating == null ? "—" : summary.avgRating.toFixed(2)}</span>
          <span className="text-xs muted">{summary.rated ? `${fmt(summary.rated)} rated, ${Math.round((summary.low / summary.rated) * 100)}% at 1 or 2 stars` : "nothing rated in this view"}</span>
        </div>
        <div className={s.kpi}>
          <span className="eyebrow">Sources</span>
          <span className="serif">{summary.byKind.length}</span>
          <span className="text-xs muted">{summary.byKind.slice(0, 3).map(k => `${sourceLabel(k.kind)} ${fmt(k.n)}`).join(", ") || "none yet"}</span>
        </div>
        {scope.channel === "production" && (
          <div className={s.kpi}>
            <span className="eyebrow">Beta feedback</span>
            <span className="serif">{fmt(summary.beta)}</span>
            <span className="text-xs muted">{summary.beta ? <Link href={`/signals${signalQuery(scope, { channel: "beta" })}`} style={{ color: "inherit" }}>Kept apart. Show it</Link> : "kept apart from released apps"}</span>
          </div>
        )}
      </div>
      <SortStrip count={unsorted.total}>
        <NotSorted total={unsorted.total} groups={unsorted.groups} requests={requests} canWrite={may(user, "requests.edit")} />
      </SortStrip>
      <Card>
        {rows.length === 0 ? (
          <div className={s.empty}>
            {summary.total === 0 && !scope.kind && !scope.q
              ? <>No feedback in this range. {may(user, "connections.manage") ? <Link href="/settings/integrations#reviews">Connect App Store, Google Play or upload a file</Link> : "An admin can connect app stores or upload a file."}</>
              : "Nothing matches these filters."}
          </div>
        ) : (
          <>
            <SignalList rows={rows.slice(0, shown)} />
            {rows.length > shown && (
              <div className={s.more}><Link href={`/signals${signalQuery(scope)}${query ? "&" : "?"}n=${shown + PAGE}`} scroll={false} className="btn sm" style={{ textDecoration: "none" }}>Show more</Link></div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
