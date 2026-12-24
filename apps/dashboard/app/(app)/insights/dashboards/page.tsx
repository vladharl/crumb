import Link from "next/link";
import { Card, PageHead, Pill } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { getPerms } from "@/lib/permissions-server";
import { can, may } from "@/lib/permissions";
import { listDashboards } from "@/lib/dashboards-db";
import { editorOptions } from "@/lib/dashboards-page";
import { scheduleText } from "@/lib/dashboards";
import { NewDashboard } from "./DashboardControls";
import s from "../insights.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Dashboards" };

export default async function Dashboards(props: { searchParams?: Promise<Record<string, string | undefined>> }) {
  const searchParams = await props.searchParams;
  const { workspace, user } = await getActiveSession();
  const hideArr = !can(await getPerms(), "arr.view");
  const canManage = may(user, "requests.edit");
  const [list, opts] = await Promise.all([listDashboards(workspace.id, user.id), editorOptions(workspace.id, user.id, canManage ? workspace : null)]);
  // From Insights' More menu: start from the filter on screen.
  const from = typeof searchParams?.from === "string" ? searchParams.from.slice(0, 2000) : null;
  return (
    <div className={s.page}>
      <PageHead crumb="Reports" title="Dashboards" />
      <div className={s.reqHead}>
        <NewDashboard open={from !== null} initial={null} startQuery={from}
          filters={opts.filters} members={opts.members} channels={opts.channels} me={user.id} canManage={canManage} hideArr={hideArr} />
      </div>
      <Card>
        {list.length === 0 ? (
          <div className="card-body"><p className="text-sm muted" style={{ margin: 0 }}>No dashboards yet. Pick the cards you check every week and have them emailed.</p></div>
        ) : (
          <div className={s.dashList}>
            {list.map(d => (
              <Link key={d.id} href={`/insights/dashboards/${d.id}`} className={s.dashRow}>
                <span className="fw-med grow truncate">{d.name}</span>
                {d.shared && <Pill ring>Team</Pill>}
                <span className="text-xs muted">{d.cards.length} {d.cards.length === 1 ? "card" : "cards"} · {scheduleText(d.schedule)}</span>
              </Link>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
