import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { Card, Ic, PageHead, SkeletonCard } from "@crumb/ui";
import { db, insightViews } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { hasFeature } from "@/lib/entitlements";
import { Reveal } from "@/components/Reveal";
import { parseScope, scopeQuery, filterCount, rangeLabel, type Scope } from "@/lib/insights/scope";
import { hasAnyFeedback, loadFilterOptions, loadKpis, type Ctx } from "@/lib/insights/data";
import { getPerms } from "@/lib/permissions-server";
import { can, may } from "@/lib/permissions";
import { maskArrDeep } from "@/lib/arr-mask";
import { listFields } from "@/lib/custom-fields-db";
import { Tiles } from "@/components/skeletons/kit";
import { Toolbar } from "./Toolbar";
import * as C from "./cards";
import s from "./insights.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reports" };

/** One card, streamed in behind its own skeleton. */
function Slot({ children, lines = 4, title }: { children: ReactNode; lines?: number; title?: string }) {
  return <Suspense fallback={<SkeletonCard title={title} lines={lines} />}><Reveal>{children}</Reveal></Suspense>;
}

export default async function InsightsPage(
  props: { searchParams?: Promise<Record<string, string | string[] | undefined>> }
) {
  const searchParams = await props.searchParams;
  const { workspace, user } = await getActiveSession();
  const perms = await getPerms();
  const hideArr = !can(perms, "arr.view");
  const scope = parseScope(searchParams ?? {});
  // Tiers are ARR bands, so a viewer who may not see ARR cannot filter,
  // compare or group by them either.
  // The same goes for ranking by ARR and the Revenue section.
  if (hideArr) {
    scope.tier = null;
    if (scope.cmp?.startsWith("tier:")) scope.cmp = null;
    scope.rank = "accounts";
    if (scope.section === "revenue") scope.section = "overview";
  }
  const ctx: Ctx = { ws: workspace.id, s: scope, me: user.id, now: new Date(), hideArr };
  const hasLocations = ((await db.execute(sql`select exists (select 1 from accounts where workspace_id = ${workspace.id} and level = 'location') as x`)) as unknown as Array<{ x: boolean }>)[0]?.x ?? false;
  const canManage = may(user, "requests.edit");
  const ai = hasFeature(workspace, "ai");
  const targetHours = workspace.firstReplyTargetHours ?? 24;

  const [any, options, views, k] = await Promise.all([
    hasAnyFeedback(workspace.id),
    loadFilterOptions(workspace.id).then(o => (hideArr ? maskArrDeep({ ...o, accounts: [...o.accounts].sort((a, b) => a.name.localeCompare(b.name)) }) : o)),
    db.select().from(insightViews)
      .where(and(eq(insightViews.workspaceId, workspace.id), or(eq(insightViews.workspaceUserId, user.id), eq(insightViews.shared, true))))
      .orderBy(desc(insightViews.shared), insightViews.name),
    loadKpis(ctx, targetHours),
  ]);

  // The Reports picker above the page names each section as a question.
  const REPORT_TITLE: Record<string, string> = { overview: "Overview", revenue: "What customers want", loop: "How fast we answer", themes: "Areas over time" };
  const head = <PageHead crumb="Reports" title={scope.account && scope.section === "revenue" ? "What this customer wants" : REPORT_TITLE[scope.section] ?? "Overview"} />;

  // Nothing has ever come in: name the next step instead of a page of zeros.
  if (!any) {
    return (
      <>
        {head}
        <Card>
          <div className="inbox-empty">
            <p className="inbox-empty-head">Nothing to measure yet</p>
            <p className="inbox-empty-sub">Once customers send feedback, this page shows how fast you answer and close requests, and the ARR behind the open ones.</p>
            <Link href="/settings/install" className="inbox-empty-link">Install the widget <Ic.chevR style={{ width: 11, height: 11 }} /></Link>
          </div>
        </Card>
      </>
    );
  }

  const p = { ctx, canManage };
  const segRaw = searchParams?.seg;
  const seg = typeof segRaw === "string" ? segRaw : "";
  const segFields = scope.section === "loop" ? (await listFields(workspace.id, "account")).filter(f => f.type === "select").map(f => ({ id: f.id, label: f.label })) : [];
  const account = scope.account ? options.accounts.find(a => a.id === scope.account)?.name : null;
  const scopeText = account ? ` for ${account}` : "";

  return (
    <div className={s.page}>
      {head}
      <Toolbar
        query={scopeQuery(scope)}
        options={options}
        views={views.map(v => ({ id: v.id, name: v.name, query: v.query, shared: v.shared, mine: v.workspaceUserId === user.id }))}
        canManage={canManage}
        isAdmin={may(user, "settings.manage")}
        arrHidden={hideArr}
        hasLocations={hasLocations}
        canExport={can(perms, "data.export")}
        resultCount={k.vol.cur}
      />
      {filterCount(scope) > 0 && k.vol.cur === 0 && k.open === 0 && (
        <p className={s.note}>Nothing matches these filters in {rangeLabel(scope.range).toLowerCase()}. Try a wider range or fewer filters.</p>
      )}
      <Section scope={scope}>
        {scope.section === "overview" && (
          <>
            {scope.account && <Slot lines={2}><C.AccountHeadCard {...p} /></Slot>}
            <Suspense fallback={<Tiles n={6} h={114} />}><Reveal><C.KpiGrid {...p} targetHours={targetHours} aiEntitled={ai} /></Reveal></Suspense>
            <Slot lines={2}><C.WhatChanged {...p} /></Slot>
            <div className={s.grid2}>
              <Slot title="From request to told" lines={8}><C.FunnelCard {...p} /></Slot>
              <Slot title="What should we build?" lines={8}><C.BuildCard {...p} /></Slot>
            </div>
            <Slot><C.UntoldCard {...p} /></Slot>
            <Slot title="Requests over time" lines={6}><C.TrendCard {...p} /></Slot>
            {ai && <C.AskCard scopeText={scopeText} />}
          </>
        )}
        {scope.section === "loop" && (
          <>
            <Suspense fallback={<Tiles n={6} h={114} />}><Reveal><C.KpiGrid {...p} targetHours={targetHours} aiEntitled={false} /></Reveal></Suspense>
            <div className={s.grid2}>
              <Slot title="From request to told" lines={8}><C.FunnelCard {...p} /></Slot>
              <Slot title="Reply target and decisions" lines={8}><C.TargetCard {...p} targetHours={targetHours} /></Slot>
            </div>
            <Slot><C.UntoldCard {...p} /></Slot>
            <div className={s.grid2}>
              <Slot title="Open requests by age"><C.AgingCard {...p} /></Slot>
              <Slot title="Waiting longest for a first reply"><C.OldestCard {...p} /></Slot>
            </div>
            <div className={s.grid2}>
              <Slot title="Time to outcome, spread"><C.SpreadCard {...p} /></Slot>
              <Slot title="Status breakdown"><C.StatusCard {...p} /></Slot>
            </div>
            <Slot title="By teammate"><C.TeamCard {...p} /></Slot>
            <Slot title="Reply speed by segment"><C.SegmentCard {...p} seg={seg} fields={segFields} /></Slot>
          </>
        )}
        {scope.section === "revenue" && (
          <>
            {scope.account && <Slot lines={2}><C.AccountHeadCard {...p} /></Slot>}
            {/* One customer has one ARR, so splitting it by status, month or size says nothing. */}
            {!scope.account && <div className={s.grid2}>
              <Slot title="ARR by status"><C.StatusArrCard {...p} /></Slot>
              {!hideArr && <Slot title="Requests by customer size"><C.TierCard {...p} /></Slot>}
            </div>}
            <Slot title="What should we build?" lines={8}><C.BuildCard {...p} /></Slot>
            {scope.account && <Slot title="Timeline" lines={6}><C.TimelineCard {...p} /></Slot>}
            {!scope.account && <Slot title="Top customers" lines={6}><C.TopAccountsCard {...p} /></Slot>}
            <div className={scope.account ? undefined : s.grid2}>
              {!scope.account && <Slot title="Shipped ARR by month"><C.ShippedMonthCard {...p} /></Slot>}
              <Slot title={scope.account ? "Shipped for this customer" : "Shipped for customers"}><C.ShippedListCard {...p} /></Slot>
            </div>
            {!scope.account && (
              <div className={s.grid2}>
                <Slot><C.QuietCard {...p} /></Slot>
                {ai && <Slot><C.AtRiskCard {...p} /></Slot>}
              </div>
            )}
          </>
        )}
        {scope.section === "themes" && (
          <>
            <Slot title="Requests over time" lines={6}><C.TrendCard {...p} /></Slot>
            <div className={s.grid2}>
              <Slot title="Busiest areas" lines={8}><C.ThemesCard {...p} /></Slot>
              <Slot title="Biggest changes" lines={8}><C.MoversCard {...p} /></Slot>
            </div>
            <Slot title="By type and source"><C.MixCard {...p} /></Slot>
            <Slot><C.HeatmapCard {...p} /></Slot>
            {ai && (
              <div className={s.grid2}>
                <Slot title="Emerging topics"><C.EmergingCard {...p} /></Slot>
                <Slot><C.SentimentCard {...p} /></Slot>
              </div>
            )}
            <div className={s.grid2}>
              <Slot><C.SeverityCard {...p} aiEntitled={ai} /></Slot>
              <Slot><C.ImpactCard {...p} /></Slot>
            </div>
          </>
        )}
      </Section>
    </div>
  );
}

function Section({ scope, children }: { scope: Scope; children: ReactNode }) {
  return <div className={s.section} data-section={scope.section}>{children}</div>;
}
