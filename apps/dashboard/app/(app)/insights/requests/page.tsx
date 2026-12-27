import Link from "next/link";
import { sql, type SQL } from "drizzle-orm";
import { Card, PageHead, StatusPill, STATUS_LABELS, type Status } from "@crumb/ui";
import { db } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { formatArr } from "@/lib/priority";
import { HIDDEN_ARR } from "@/lib/arr-mask";
import { can } from "@/lib/permissions";
import { getPerms } from "@/lib/permissions-server";
import { formatDate } from "@/lib/timefmt";
import { parseScope, insightsHref, rangeLabel, type Metric } from "@/lib/insights/scope";
import { filtersSql, inRange, isOpenSql, GROUP_ARR, DECIDED_SQL, HAS_OUTCOME } from "@/lib/insights/scope-sql";
import { untoldSql } from "@/lib/asker-sql";
import { AGE_BUCKETS } from "@/lib/insights/data";
import s from "../insights.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Requests" };

const LIMIT = 200;
const TITLES: Record<Metric, string> = {
  new: "New requests", open: "Open requests", awaiting: "Waiting on a first reply", untold: "Shipped, customer not told",
  shipped: "Shipped", decided: "Decided", status: "By status", aged: "Open requests by age", told: "Requests closed", replied: "Got a reply", heard: "Shipped, customer told",
  build: "Ideas not on the roadmap", fix: "Bugs to fix",
};

/** The requests behind an Insights number: the same scope, as a list. */
export default async function InsightsRequests(
  props: { searchParams?: Promise<Record<string, string | string[] | undefined>> }
) {
  const searchParams = await props.searchParams;
  const sp = searchParams ?? {};
  const one = (k: string) => (Array.isArray(sp[k]) ? (sp[k] as string[])[0] : (sp[k] as string | undefined));
  const { workspace, user } = await getActiveSession();
  const hideArr = !can(await getPerms(), "arr.view");
  const scope = parseScope(sp);
  if (hideArr) scope.tier = null;
  const asked = one("m") ?? "";
  const m = (Object.hasOwn(TITLES, asked) ? asked : "new") as Metric;
  const r = scope.range;
  const created = inRange(sql`i.created_at`, r.since, r.until);
  const statuses = (one("status") ?? "").split(",").filter(x => Object.hasOwn(STATUS_LABELS, x));
  const age = AGE_BUCKETS.find(b => b.key === one("age"));
  const shippedIn = sql`exists (select 1 from status_events e where e.item_id = i.id and e.to_status = 'shipped' and ${inRange(sql`e.at`, r.since, r.until)}
    and e.at = (select min(e2.at) from status_events e2 where e2.item_id = i.id and e2.to_status = 'shipped'))`;
  const WHERE: Record<Metric, SQL> = {
    new: created,
    open: isOpenSql,
    awaiting: sql`${isOpenSql} and not exists (select 1 from replies x where x.item_id = i.id and x.workspace_user_id is not null and x.internal = false)`,
    untold: sql`i.status = 'shipped' and ${shippedIn} and ${untoldSql(sql`i`)}`,
    shipped: sql`i.status = 'shipped' and ${shippedIn}`,
    decided: sql`${created} and ${DECIDED_SQL}`,
    build: sql`i.status in ('open','review') and i.type = 'idea' and i.initiative_id is null`,
    fix: sql`i.status in ('open','review') and i.type = 'bug'`,
    replied: sql`${created} and exists (select 1 from replies x where x.item_id = i.id and x.workspace_user_id is not null and x.internal = false)`,
    heard: sql`${created} and i.status = 'shipped' and not ${untoldSql(sql`i`)}`,
    told: sql`${created} and ${HAS_OUTCOME} and exists (select 1 from status_events e where e.item_id = i.id and e.to_status in ('shipped','declined'))`,
    status: statuses.length ? sql`${created} and i.status in (${sql.join(statuses.map(x => sql`${x}`), sql`, `)})` : created,
    aged: age ? sql`${isOpenSql} and i.created_at <= now() - make_interval(days => ${age.from}) and i.created_at > now() - make_interval(days => ${Math.min(age.to, 36500)})` : isOpenSql,
  };
  // One area's own ideas, without the areas under it: a line of "What should we build?".
  const own = one("own") === "1" && scope.area ? sql` and i.product_area_id = ${scope.area}::uuid` : sql``;
  const rows = (await db.execute(sql`
    select i.short_id, i.title, i.status, i.type, a.name as account, ${GROUP_ARR} as arr, i.created_at
    from items i join accounts a on a.id = i.account_id
    where ${filtersSql(workspace.id, scope, user.id)} and ${WHERE[m]}${own}
    order by ${m === "open" || m === "aged" || m === "awaiting" ? sql`i.created_at asc` : (hideArr ? sql`i.created_at desc` : sql`arr desc, i.created_at desc`)}
    limit ${LIMIT + 1}`)) as unknown as Array<{ short_id: string; title: string; status: string; type: string; account: string; arr: string | number; created_at: string | Date }>;
  const more = rows.length > LIMIT;
  const list = rows.slice(0, LIMIT);
  const snapshot = m === "build" || m === "fix" || m === "open" || m === "aged" || m === "awaiting";
  const title = m === "status" && statuses.length ? statuses.map(x => STATUS_LABELS[x as Status]).join(", ") : m === "aged" && age ? `Open for ${age.label.toLowerCase()}` : TITLES[m];

  return (
    <div className={s.page}>
      <PageHead crumb={<Link href={insightsHref(scope)}>Reports</Link>} title={title} />
      <div className={s.reqHead}>
        <Link href={insightsHref(scope)} className={s.linkBtn}>← Back to Reports</Link>
        <span className="text-sm muted">{list.length}{more ? "+" : ""} {list.length === 1 ? "request" : "requests"} · {snapshot ? "right now" : rangeLabel(r)}</span>
      </div>
      <Card>
        {list.length === 0 ? <div className="card-body"><p className="text-sm muted" style={{ margin: 0 }}>No requests match.</p></div> : (
          <div className={s.reqList}>
            {list.map(x => (
              <Link key={x.short_id} href={`/thread/${x.short_id}`} className={s.reqRow}>
                <span className="mono text-xs muted">{x.short_id}</span>
                <span className="fw-med truncate">{x.title}</span>
                <StatusPill status={x.status as Status} plain={x.status === "open"} />
                <span className={s.reqMeta}>{x.account} · {hideArr ? `${HIDDEN_ARR} ARR` : formatArr(Number(x.arr), " ARR", "ARR not set")} · {formatDate(new Date(x.created_at))}</span>
              </Link>
            ))}
          </div>
        )}
      </Card>
      {more && <p className={s.note}>Showing the first {LIMIT}. Narrow the filters to see the rest.</p>}
    </div>
  );
}
