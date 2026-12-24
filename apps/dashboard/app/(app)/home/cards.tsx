import Link from "next/link";
import type { ReactNode } from "react";
import { sql } from "drizzle-orm";
import { Card, CardHead, OPEN_STATUSES } from "@crumb/ui";
import { db } from "@crumb/db";
import { formatArr } from "@/lib/priority";
import { HIDDEN_ARR } from "@/lib/arr-mask";
import { parseSignalScope, PLATFORM_LABEL } from "@/lib/signals/scope";
import { releaseList } from "@/lib/signals/query";
import { accountRiskSignals } from "@/lib/insights/churn";
import { riskReasons } from "@/lib/insights/risk-words";
import { renewalLabel, withinDays } from "@/lib/pipeline";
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

/**
 * Customers at risk, the soonest renewal first, each with the reason. Without
 * AI reading there is no risk level: then it's who renews within 60 days, and
 * the biggest accounts, that still have an open request.
 */
export async function RiskCard({ ws, q, hideArr, ai }: Props & { ai: boolean }) {
  const [list, signals] = await Promise.all([
    db.execute<{ id: string; name: string; arr: number; renewal: string | null; open: number }>(sql`
      select a.id, a.name, a.arr_cents::float as arr, to_char(a.renewal_date, 'YYYY-MM-DD') as renewal,
        (select count(distinct h.id)::int from items g join items h on h.id = coalesce(g.merged_into_id, g.id)
          where g.account_id = a.id and h.merged_into_id is null and h.status in (${sql.join(OPEN.map(x => sql`${x}`), sql`, `)})) as open
      from accounts a
      where a.workspace_id = ${ws}::uuid
      order by a.renewal_date asc nulls last, ${hideArr ? sql`a.name` : sql`a.arr_cents desc`}`),
    ai ? accountRiskSignals(ws) : Promise.resolve([]),
  ]);
  const now = Date.now();
  const risk = new Map(signals.map(x => [x.accountId, x]));
  const all = [...list].map(r => {
    const ms = r.renewal ? new Date(`${r.renewal}T00:00:00Z`).getTime() : null;
    const x = risk.get(r.id);
    return { ...r, soon: withinDays(ms, 60, now), label: withinDays(ms, 90, now) ? renewalLabel(ms, now) : null, high: x?.riskLevel === "high", why: x ? riskReasons(x) : [] };
  });
  const rows = (ai && all.some(r => r.why.length > 0)
    ? all.filter(r => r.high || (r.soon && r.why.length > 0))
    : all.filter(r => r.open > 0).sort((a, b) => Number(b.soon) - Number(a.soon))
  ).slice(0, 5);
  return (
    <Card>
      <CardHead title={q} />
      <div className="card-body col gap-1">
        {rows.length === 0 ? <p className={`${s.empty} card-empty`}>No customer is at risk right now.</p> : rows.map(r => (
          <Link key={r.id} href={`/accounts/${r.id}`} className={s.row}>
            <span className="col" style={{ minWidth: 0 }}>
              <span className={s.left}><span className="fw-med truncate">{r.name}</span>{r.label && <span className={s.flag}>{r.label}</span>}</span>
              {r.why.length > 0 && <span className="text-xs muted truncate">{r.why.join(", ")}</span>}
            </span>
            <span className={s.right}>{r.open} open · {hideArr ? HIDDEN_ARR : formatArr(r.arr, "", "$0")}</span>
          </Link>
        ))}
      </div>
    </Card>
  );
}
