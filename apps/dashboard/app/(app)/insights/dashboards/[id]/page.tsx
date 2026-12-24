import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHead, Pill } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { getPerms } from "@/lib/permissions-server";
import { can, may } from "@/lib/permissions";
import { dashboardScope, getDashboard } from "@/lib/dashboards-db";
import { editorOptions } from "@/lib/dashboards-page";
import { cleanCards, describeQuery, scheduleText } from "@/lib/dashboards";
import { rangeLabel } from "@/lib/insights/scope";
import type { Ctx } from "@/lib/insights/data";
import { DashboardCards } from "../DashboardCards";
import { DashboardMenu } from "../DashboardControls";
import s from "../../insights.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Dashboard" };

export default async function DashboardPage(
  props: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | undefined>> }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const { workspace, user } = await getActiveSession();
  const d = await getDashboard(workspace.id, user.id, params.id);
  if (!d) notFound();
  const hideArr = !can(await getPerms(), "arr.view");
  const canManage = may(user, "requests.edit");
  const canEdit = d.workspaceUserId === user.id || (d.shared && may(user, "settings.manage"));
  const scope = dashboardScope(d.query, hideArr);
  const ctx: Ctx = { ws: workspace.id, s: scope, me: user.id, now: new Date(), hideArr };
  const cards = cleanCards(d.cards, hideArr);
  const opts = canEdit ? await editorOptions(workspace.id, user.id, canManage ? workspace : null) : null;
  const filterName = opts?.filters.find(f => f.value === new URLSearchParams([...new URLSearchParams(d.query)].filter(([k]) => k !== "t")).toString())?.label;
  return (
    <div className={s.page}>
      <PageHead crumb={<Link href="/insights/dashboards">Dashboards</Link>} title={d.name} />
      <div className={s.reqHead}>
        <span className="text-sm muted">{filterName ?? describeQuery(d.query) ?? "Filtered requests"} · {rangeLabel(scope.range)} · {scheduleText(d.schedule)}</span>
        {d.shared && <Pill ring>Team</Pill>}
        <Link className={s.linkBtn} href={`/insights?${d.query}`}>Open in Reports</Link>
        {opts && (
          <DashboardMenu canDelete initial={{ id: d.id, name: d.name, query: d.query, cards: d.cards, shared: d.shared, schedule: d.schedule }}
              filters={opts.filters} members={opts.members} channels={opts.channels} me={user.id} canManage={canManage} hideArr={hideArr} />
        )}
      </div>
      {cards.length ? <DashboardCards seg={typeof searchParams?.seg === "string" ? searchParams.seg : "queue"} cards={cards} ctx={ctx} canManage={canManage} targetHours={workspace.firstReplyTargetHours ?? 24} />
        : <p className="text-sm muted">No cards you can see here.</p>}
    </div>
  );
}
