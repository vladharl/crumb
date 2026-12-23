import Link from "next/link";
import type { ReactNode } from "react";
import { sql } from "drizzle-orm";
import { Card, CardHead, OPEN_STATUSES } from "@crumb/ui";
import { db } from "@crumb/db";
import { formatArr } from "@/lib/priority";
import { formatDate } from "@/lib/timefmt";
import { HIDDEN_ARR } from "@/lib/arr-mask";
import { parseSignalScope, PLATFORM_LABEL } from "@/lib/signals/scope";
import { releaseList } from "@/lib/signals/query";
import s from "./home.module.css";

// Home's own two cards. The rest come from Insights (insights/cards.tsx).

type Props = { ws: string; q: ReactNode; hideArr: boolean };

const stars = (n: number | null) => (n == null ? "no ratings" : `★${n.toFixed(1)}`);

/** Per app, its newest version against the one before: rating and 1-2 star share. */
export async function ReleaseCard({ ws, q }: Props) {
  const scope = { ...parseSignalScope({ t: "90d" }), channel: "production" as const };
  const apps = await Promise.all(["ios", "android"].map(async p => ({ p, list: await releaseList(ws, scope, p) })));
  const rows = apps.filter(a => a.list.length > 0).map(({ p, list }) => {
    const [cur, prev] = list;
    const lowShare = (r: typeof cur) => (r.n ? r.low / r.n : 0);
    const worse = prev != null && ((cur.avg != null && prev.avg != null && cur.avg <= prev.avg - 0.3) || lowShare(cur) >= lowShare(prev) + 0.15);
    return { p, cur, prev, worse };
  });
  return (
    <Card>
      <CardHead title={q} />
      <div className="card-body col gap-1">
        {rows.length === 0 ? (
          <p className={`${s.empty} card-empty`}>No app versions yet. Connect App Store or Google Play in <Link href="/settings/integrations#reviews">Settings</Link> to see each release&apos;s reviews here.</p>
        ) : rows.map(r => (
          <Link key={r.p} href={`/signals/releases?platform=${r.p}&version=${encodeURIComponent(r.cur.version)}`} className={s.row}>
            <span className={s.left}><span className="fw-med">{PLATFORM_LABEL[r.p] ?? r.p} {r.cur.version}</span>{r.worse && <span className={s.flag}>worse</span>}</span>
            <span className={s.right}>{r.prev ? `${stars(r.prev.avg)} → ${stars(r.cur.avg)}` : stars(r.cur.avg)} · {r.cur.low} of {r.cur.n} low</span>
          </Link>
        ))}
      </div>
    </Card>
  );
}

const OPEN = [...OPEN_STATUSES];

/** Customers renewing in the next 60 days with open asks, then the biggest accounts with the most waiting. */
export async function RiskCard({ ws, q, hideArr }: Props) {
  const rows = [...await db.execute<{ id: string; name: string; arr: number; renewal: string | null; open: number }>(sql`
    select a.id, a.name, a.arr_cents::float as arr, to_char(a.renewal_date, 'YYYY-MM-DD') as renewal,
      (select count(*)::int from items i where i.account_id = a.id and i.status in (${sql.join(OPEN.map(x => sql`${x}`), sql`, `)})) as open
    from accounts a
    where a.workspace_id = ${ws}::uuid
    order by (a.renewal_date is not null and a.renewal_date < now() + interval '60 days') desc, a.renewal_date asc nulls last, a.arr_cents desc
    limit 40`)].filter(r => r.open > 0).slice(0, 5);
  const soon = (d: string | null) => d != null && new Date(`${d}T00:00:00Z`).getTime() < Date.now() + 60 * 86_400_000;
  return (
    <Card>
      <CardHead title={q} />
      <div className="card-body col gap-1">
        {rows.length === 0 ? <p className={`${s.empty} card-empty`}>No customer is waiting on an open request.</p> : rows.map(r => (
          <Link key={r.id} href={`/accounts/${r.id}`} className={s.row}>
            <span className={s.left}><span className="fw-med truncate">{r.name}</span>{soon(r.renewal) && <span className={s.flag}>renews {formatDate(r.renewal!, { utc: true })}</span>}</span>
            <span className={s.right}>{r.open} open · {hideArr ? HIDDEN_ARR : formatArr(r.arr, "", "$0")}</span>
          </Link>
        ))}
      </div>
    </Card>
  );
}
