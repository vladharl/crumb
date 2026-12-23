import Link from "next/link";
import type { ReactNode } from "react";
import { Card, CardHead, Pill, StatusPill, STATUS_LABELS, type Status } from "@crumb/ui";
import { formatArr } from "@/lib/priority";
import { formatDate } from "@/lib/timefmt";
import { accountRiskSignals, atRiskAccounts, atRiskArrCents } from "@/lib/insights/churn";
import {
  compareScope, requestsHref, insightsHref, rangeLabel, sourceLabel, TIERS, TYPES, type Scope,
} from "@/lib/insights/scope";
import * as Raw from "@/lib/insights/data";
import { HIDDEN_ARR, maskArrDeep } from "@/lib/arr-mask";
import { ChartOrTable, Info, LineChart, Spark, TrendBars, type TrendPoint } from "./charts";
import { MakeInitiative, NotifyAllButton, NotifyButton, TargetPicker } from "./Actions";
import { SegmentPick } from "./SegmentPick";
import s from "./insights.module.css";
import { SIGNIFICANT_AT, changeText, rankMovers, splitPValue } from "@/lib/insights/trends";

// Every Insights card. Each is an async server component that loads its own
// data, so the page streams them in one by one behind skeletons and a slow
// query holds up only its own card.

// Every loader takes the Ctx first. When the viewer may not see ARR, its
// result passes through maskArrDeep before any card renders it, so no card
// can forget to hide an amount.
const D = new Proxy(Raw, {
  get(t, k) {
    const v = Reflect.get(t, k);
    if (typeof v !== "function") return v;
    return (...args: unknown[]) => {
      const out = v(...args);
      const hide = (args[0] as Raw.Ctx | undefined)?.hideArr === true;
      return hide && out instanceof Promise ? out.then(maskArrDeep) : out;
    };
  },
}) as typeof Raw;
declare namespace D { type Ctx = Raw.Ctx; type Pair = Raw.Pair; type Kpis = Raw.Kpis; type ThemeRow = Raw.ThemeRow; type RequestRowT = Raw.RequestRow; type SegmentSplit = Raw.SegmentSplit }

/** The churn signals, masked like the loaders when ARR is hidden. */
const riskSignals = async (ctx: Raw.Ctx)=> {
  const sig = await accountRiskSignals(ctx.ws);
  return ctx.hideArr ? maskArrDeep(sig) : sig;
};

// Home reuses these cards: `q` replaces the title with Home's question (a
// link to the full page) and `empty` is what to say when a card that would
// otherwise hide itself has nothing to show.
export type CardProps = { ctx: D.Ctx; canManage: boolean; q?: ReactNode; empty?: string };

/** A Home question card with nothing to show, or null on Insights. */
function Quiet({ q, empty }: { q?: ReactNode; empty?: string }) {
  if (!q || !empty) return null;
  return <Card><CardHead title={q} /><div className="card-body"><Empty>{empty}</Empty></div></Card>;
}

// ─── Shared bits ─────────────────────────────────────────────

export function dur(seconds: number): string {
  if (!seconds || seconds < 0) return "—";
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

type Tone = "good" | "bad" | "muted";
const TONE: Record<Tone, string> = { good: "var(--green-deep)", bad: "var(--rust-deep)", muted: "var(--mute)" };

/** Change against the prior period. Durations: lower is better. */
function durDelta(p: D.Pair, has: boolean): { text: string; tone: Tone } | null {
  if (!has || !p.curN || !p.prevN) return null;
  const d = Math.round(p.cur - p.prev);
  if (Math.abs(d) < 60) return { text: "about the same", tone: "muted" };
  return d < 0 ? { text: `↓ ${dur(-d)} faster`, tone: "good" } : { text: `↑ ${dur(d)} slower`, tone: "bad" };
}
function countDelta(cur: number, prev: number, has: boolean): { text: string; tone: Tone } | null {
  if (!has) return null;
  const d = cur - prev;
  if (d === 0) return { text: "same as before", tone: "muted" };
  return { text: `${d > 0 ? "▲" : "▼"} ${Math.abs(d)} vs before`, tone: "muted" };
}

function Delta({ d }: { d: { text: string; tone: Tone } | null }) {
  return d ? <span className={s.delta} style={{ color: TONE[d.tone] }}>{d.text}</span> : null;
}

function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className={`${s.empty} card-empty`}><p>{children}</p>{action}</div>;
}

function Bar({ pct, color = "var(--brown-30)" }: { pct: number; color?: string }) {
  return <span className={s.track}><span style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: color }} /></span>;
}

export const STATUS_COLOR: Record<string, string> = {
  open: "color-mix(in oklab, var(--text) 42%, transparent)", review: "color-mix(in oklab, var(--text) 42%, transparent)", duplicate: "color-mix(in oklab, var(--text) 22%, transparent)",
  planned: "color-mix(in oklab, var(--ember) 55%, var(--surface))", progress: "var(--ember)", shipped: "var(--green)", declined: "var(--rust)",
  deferred: "var(--amber)", resolved: "color-mix(in oklab, var(--green) 55%, transparent)",
};
const TYPE_COLOR: Record<string, string> = { bug: "var(--rust)", idea: "var(--accent)", question: "var(--amber)", integration: "var(--ember)" };
const TYPE_LABEL = Object.fromEntries(TYPES.map(t => [t.key, t.label]));
const TIER_LABEL = Object.fromEntries(TIERS.map(t => [t.key, t.label]));
const STATUS_ORDER = Object.keys(STATUS_LABELS) as Status[];

function RowLink({ href, left, right }: { href: string; left: ReactNode; right: ReactNode }) {
  return (
    <Link href={href} className={s.row}>
      <span className={s.rowLeft}>{left}</span>
      <span className={s.rowRight}>{right}</span>
    </Link>
  );
}

// ─── Overview ────────────────────────────────────────────────

/** Up to three changes worth knowing about, each a link. */
export async function WhatChanged({ ctx, q, empty }: CardProps) {
  const [k, themes, untold] = await Promise.all([
    D.loadKpis(ctx, 24), D.loadThemes(ctx), D.loadUntold(ctx, 1),
  ]);
  const lines: Array<{ text: string; href: string }> = [];
  // Only changes the prior-period test calls clear (lib/insights/trends).
  if (k.hasPrev && k.vol.prev >= 3) {
    const ch = (k.vol.cur - k.vol.prev) / k.vol.prev;
    if (Math.abs(ch) >= 0.25 && splitPValue(k.vol.cur, k.vol.prev) < SIGNIFICANT_AT) lines.push({ text: `Requests ${ch > 0 ? "up" : "down"} ${Math.round(Math.abs(ch) * 100)}% (${k.vol.cur} vs ${k.vol.prev}).`, href: requestsHref(ctx.s, "new") });
  }
  const riser = themes.rows.filter(t => t.prev >= 2 && t.cur >= t.prev * 1.5 && splitPValue(t.cur, t.prev) < SIGNIFICANT_AT).sort((a, b) => b.cur - b.prev - (a.cur - a.prev))[0];
  if (riser) lines.push({ text: `${riser.name} is up to ${riser.cur} requests from ${riser.prev}.`, href: insightsHref(ctx.s, themes.from === "map" ? { area: riser.id } : { initiative: riser.id }) });
  const r = durDelta(k.resp, k.hasPrev);
  if (r && r.tone !== "muted") lines.push({ text: `First reply ${r.tone === "good" ? "sped up" : "slowed"} to ${dur(k.resp.cur)} (from ${dur(k.resp.prev)}).`, href: insightsHref(ctx.s, { section: "loop" }) });
  const l = durDelta(k.loop, k.hasPrev);
  if (l && l.tone !== "muted" && lines.length < 3) lines.push({ text: `Time to outcome ${l.tone === "good" ? "fell" : "rose"} to ${dur(k.loop.cur)} (from ${dur(k.loop.prev)}).`, href: insightsHref(ctx.s, { section: "loop" }) });
  if (untold.n > 0 && lines.length < 3) lines.push({ text: `${untold.n} shipped ${untold.n === 1 ? "request's customer hasn't" : "requests' customers haven't"} heard yet.`, href: requestsHref(ctx.s, "untold") });
  if (!lines.length) return <Quiet q={q} empty={empty} />;
  return (
    <Card>
      <CardHead title={q ?? "What changed"} after={<Pill ring>vs the period before</Pill>} />
      <ul className={s.changes}>
        {lines.slice(0, 3).map(x => <li key={x.text}><Link href={x.href}>{x.text}</Link></li>)}
      </ul>
    </Card>
  );
}

/** The KPI tiles; with a comparison on, a second row for the other scope. */
export async function KpiGrid({ ctx, targetHours, aiEntitled }: CardProps & { targetHours: number; aiEntitled: boolean }) {
  const cmp = compareScope(ctx.s);
  const [k, c, risk] = await Promise.all([
    D.loadKpis(ctx, targetHours),
    cmp ? D.loadKpis(D.withScope(ctx, cmp.patch), targetHours) : null,
    aiEntitled ? riskSignals(ctx) : null,
  ]);
  const tiles = (x: D.Kpis, link: boolean) => [
    { label: "Median time to outcome", value: dur(x.loop.cur), info: "From a customer speaking up to hearing the outcome: shipped or declined.", delta: durDelta(x.loop, x.hasPrev), spark: x.spark.loop, down: true, sub: x.loop.curN ? `${x.loop.curN} requests closed` : "none closed yet", href: requestsHref(ctx.s, "told") },
    { label: "Median first reply", value: dur(x.resp.cur), info: "From a request coming in to the team's first reply the customer can see.", delta: durDelta(x.resp, x.hasPrev), spark: x.spark.resp, down: true, sub: x.resp.curN ? `${x.resp.curN} answered` : "none answered yet", href: requestsHref(ctx.s, "new") },
    { label: "Open requests", value: String(x.open), info: "Requests not yet shipped, declined or resolved. Right now, whatever the range.", delta: null, spark: [], down: false, sub: "right now", href: requestsHref(ctx.s, "open") },
    { label: "ARR with open requests", value: formatArr(x.openArr, "", "$0"), info: "Combined ARR of the accounts with an open request. Each account counts once.", delta: null, spark: [], down: false, sub: "each account once", href: requestsHref(ctx.s, "open") },
    { label: "New requests", value: String(x.vol.cur), info: "Requests that came in during the range. Duplicates merged into another count once.", delta: countDelta(x.vol.cur, x.vol.prev, x.hasPrev), spark: x.spark.vol, down: false, sub: rangeLabel(ctx.s.range).toLowerCase(), href: requestsHref(ctx.s, "new") },
  ].map(t => ({ ...t, href: link ? t.href : undefined }));
  const riskArr = risk ? atRiskArrCents(risk) : 0;
  return (
    <div className={s.kpiWrap}>
      {cmp && <div className={s.kpiLabel}>This view</div>}
      <div className={s.kpis}>
        {tiles(k, true).map(t => <Kpi key={t.label} {...t} />)}
        {aiEntitled && !cmp && <Kpi label="ARR at risk" value={ctx.hideArr ? HIDDEN_ARR : formatArr(riskArr, "", "$0")} info="ARR of accounts trending negative on sentiment, or with open severe issues. Cloud AI." sub="accounts trending negative" href={insightsHref(ctx.s, { section: "revenue" })} delta={null} spark={[]} down={false} />}
      </div>
      {cmp && c && (
        <>
          <div className={s.kpiLabel}>{cmp.label}</div>
          <div className={`${s.kpis} ${s.kpisCmp}`}>
            {tiles(c, false).map(t => <Kpi key={t.label} {...t} />)}
          </div>
        </>
      )}
    </div>
  );
}

function Kpi({ label, value, info, delta, spark, down, sub, href }: {
  label: string; value: string; info: string; delta: { text: string; tone: Tone } | null; spark: number[]; down: boolean; sub: string; href?: string;
}) {
  const body = (
    <>
      <span className={s.kpiHead}><span className="eyebrow">{label}</span></span>
      <span className={s.kpiValue}><span className="serif">{value}</span><Spark values={spark} goodDown={down} /></span>
      <Delta d={delta} />
      <span className="text-xs muted">{sub}</span>
    </>
  );
  return (
    <div className={s.kpi}>
      {href ? <Link href={href} className={s.kpiLink} aria-label={`${label}: ${value}. See the requests`}>{body}</Link> : <div className={s.kpiLink}>{body}</div>}
      <span className={s.kpiInfo}><Info label={`About ${label}`}>{info}</Info></span>
    </div>
  );
}

/** How far requests from the range got along the loop. */
export async function FunnelCard({ ctx, q }: CardProps) {
  const f = await D.loadFunnel(ctx);
  const steps = [
    { key: "received", label: "Came in", n: f.received, m: "new" as const },
    { key: "replied", label: "Got a reply", n: f.replied, m: "new" as const },
    { key: "decided", label: "Decided", n: f.decided, m: "decided" as const },
    { key: "shipped", label: "Shipped", n: f.shipped, m: "shipped" as const },
    { key: "told", label: "Customer told", n: f.told, m: "told" as const },
  ];
  return (
    <Card>
      <CardHead title={q ?? <>From request to told <Info>For requests that came in during the range: how many got a reply, a decision (planned, declined or shipped), shipped, and how many of those customers were told.</Info></>} after={<Pill ring>{rangeLabel(ctx.s.range)}</Pill>} />
      <div className="card-body">
        {f.received === 0 ? <Empty>No requests came in during this range.</Empty> : (
          <ol className={s.funnel}>
            {steps.map((x, i) => {
              const drop = i > 0 ? steps[i - 1].n - x.n : 0;
              return (
                <li key={x.key}>
                  <Link href={requestsHref(ctx.s, x.m)} className={s.funnelRow}>
                    <span className={s.trailDot} data-on={x.n > 0 ? "" : undefined} aria-hidden />
                    <span className={s.funnelLabel}>{x.label}</span>
                    <Bar pct={(x.n / f.received) * 100} color={x.key === "told" ? "var(--green)" : "var(--accent)"} />
                    <span className={s.num}>{x.n}</span>
                    <span className={s.funnelDrop}>{i > 0 && drop > 0 ? `${drop} not yet` : ""}</span>
                  </Link>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </Card>
  );
}

/** Shipped requests whose customer never heard, with a Notify button on each. */
export async function UntoldCard({ ctx, canManage, q, empty }: CardProps) {
  const u = await D.loadUntold(ctx, 5);
  if (u.n === 0) return <Quiet q={q} empty={empty} />;
  const query = new URLSearchParams(requestsHref(ctx.s, "untold").split("?")[1]).toString();
  return (
    <Card>
      <CardHead title={q ?? <>Shipped, customer not told <Info>Requests that shipped during the range, where the customer never got the shipped email. Notify sends it now.</Info></>} after={<Pill ring>{u.n}</Pill>} />
      <div className="card-body col gap-1">
        {u.rows.map(r => (
          <div key={r.shortId} data-gone={`/thread/${r.shortId}`} className={s.row}>
            <Link href={`/thread/${r.shortId}`} className={s.rowLeft}><span className="mono text-xs muted">{r.shortId}</span><span className="truncate fw-med">{r.title}</span></Link>
            <span className={s.rowRight}><span className="muted">{r.account}</span><NotifyButton shortId={r.shortId} canManage={canManage} /></span>
          </div>
        ))}
        <div className={s.cardFoot}>
          <NotifyAllButton query={query} n={u.n} canManage={canManage} />
          {u.n > u.rows.length && <Link href={requestsHref(ctx.s, "untold")} className={s.linkBtn}>See all {u.n}</Link>}
        </div>
      </div>
    </Card>
  );
}

const SPLIT_LABEL: Record<string, string> = { none: "Total", type: "By type", status: "By status" };

/** Requests over the range, split by type or status. */
export async function TrendCard({ ctx, q }: CardProps) {
  const t = await D.loadTrend(ctx);
  const keys = ctx.s.split === "type" ? TYPES.map(x => x.key) : ctx.s.split === "status" ? STATUS_ORDER : ["all"];
  const name = (k: string) => (ctx.s.split === "type" ? TYPE_LABEL[k] ?? k : ctx.s.split === "status" ? STATUS_LABELS[k as Status] ?? k : "Requests");
  const color = (k: string) => (ctx.s.split === "type" ? TYPE_COLOR[k] ?? "var(--brown-30)" : ctx.s.split === "status" ? STATUS_COLOR[k] ?? "var(--brown-30)" : "var(--brown-65)");
  const fmt = (d: string) => (t.unit === "week" ? formatDate(d, { utc: true }) : new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" }));
  const points: TrendPoint[] = t.buckets.map(b => ({
    label: fmt(b.start),
    total: b.total,
    parts: keys.map(k => ({ key: k, label: name(k), n: b.parts[k] ?? 0, color: color(k) })),
    top: b.top,
    href: requestsHref(ctx.s, "new", {}, { range: { key: "custom", from: b.start, to: new Date(new Date(`${b.end}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10), since: new Date(`${b.start}T00:00:00Z`), until: new Date(`${b.end}T00:00:00Z`) } }),
  }));
  const used = keys.filter(k => t.buckets.some(b => (b.parts[k] ?? 0) > 0));
  const total = t.buckets.reduce((n, b) => n + b.total, 0);
  return (
    <Card>
      <CardHead title={q ?? "Requests over time"} after={
        <span className={s.splitLinks} role="group" aria-label="Split the chart">
          <SplitMenu scope={ctx.s} />
        </span>
      } />
      <div className="card-body">
        {total === 0 ? <Empty>No requests in this range yet.</Empty> : (
          <ChartOrTable
            label="Requests over time"
            chart={<TrendBars points={points} legend={ctx.s.split === "none" ? [] : used.map(k => ({ label: name(k), color: color(k) }))} />}
            head={["Period", "Requests", ...(ctx.s.split === "none" ? [] : used.map(name))]}
            rows={points.map(p => [p.label, p.total, ...(ctx.s.split === "none" ? [] : used.map(k => p.parts.find(x => x.key === k)?.n ?? 0))])}
          />
        )}
      </div>
    </Card>
  );
}

/** The split choice as a dropdown of links (works without script). */
function SplitMenu({ scope }: { scope: Scope }) {
  return (
    <details className={s.mini}>
      <summary className="dd-trigger sm">Split: {SPLIT_LABEL[scope.split]}<span aria-hidden className={s.chev}>▾</span></summary>
      <div className={s.miniMenu}>
        {(["none", "type", "status"] as const).map(k => (
          <Link key={k} href={insightsHref(scope, { split: k })} scroll={false} aria-current={scope.split === k ? "true" : undefined}>{SPLIT_LABEL[k]}</Link>
        ))}
      </div>
    </details>
  );
}

/** What to build next: requests still to be built, by ARR or by accounts. */
export async function TopRequestsCard({ ctx, q }: CardProps) {
  const [t, conc] = await Promise.all([D.loadTopRequests(ctx), ctx.s.rank === "arr" ? D.loadConcentration(ctx) : null]);
  const measure = (r: D.RequestRowT) => (ctx.s.rank === "arr" ? r.arr : ctx.s.rank === "locations" ? r.locations : r.reach);
  const max = Math.max(1, ...t.rows.map(measure));
  return (
    <Card>
      <CardHead title={q ?? <>Top requests to build <Info>Requests nobody has decided on yet (Open or In review), ranked by the ARR behind them (merged duplicates included, each account once) or by how many accounts asked. Change it in Sort &amp; filter.</Info></>} after={<Pill ring>{ctx.s.rank === "arr" ? "by ARR" : ctx.s.rank === "locations" ? "by locations" : "by accounts"}</Pill>} />
      <div className="card-body col gap-1">
        {t.rows.length === 0 ? <Empty>Nothing open in this view.</Empty> : t.rows.map(r => (
          <Link key={r.shortId} href={`/thread/${r.shortId}`} className={s.barRow}>
            <span className={s.barLabel}><span className="mono text-xs muted">{r.shortId}</span> {r.title}</span>
            <Bar pct={(measure(r) / max) * 100} color="var(--accent)" />
            <span className={s.num}>{ctx.s.rank === "arr" ? formatArr(r.arr, "", "$0") : measure(r)}</span>
            <span className={s.barSub}>{r.reach} {r.reach === 1 ? "account" : "accounts"}{r.locations > 0 ? ` · ${r.locations} ${r.locations === 1 ? "location" : "locations"}` : ""} · {STATUS_LABELS[r.status as Status] ?? r.status}</span>
          </Link>
        ))}
        {conc && conc.share > 0 && (
          <p className={s.note}>
            <span className="fw-med">{Math.round(conc.share * 100)}%</span> of the open demand&apos;s ARR ({ctx.hideArr ? HIDDEN_ARR : formatArr(conc.total, "", "$0")}) sits with the accounts behind the top {conc.k} requests.
            <Info label="About concentration">When a few requests carry most of the revenue, shipping them answers the most customers for the most money.</Info>
          </p>
        )}
      </div>
    </Card>
  );
}

/** Ask a question about this view (Cloud AI): opens Ask with the scope written in. */
export function AskCard({ scopeText }: { scopeText: string }) {
  const suggestions = [
    `Which enterprise accounts are waiting the longest${scopeText}?`,
    `What do customers ask for most${scopeText}?`,
    `Which bugs come up again and again${scopeText}?`,
  ];
  return (
    <Card>
      <CardHead title="Ask about this view" after={<Pill ring>AI</Pill>} />
      <div className="card-body col gap-2">
        <form action="/ask" method="get" className={s.ask}>
          <input name="q" className="input" placeholder={`Ask about your feedback${scopeText}…`} aria-label="Question" maxLength={300} />
          <button type="submit" className="btn sm primary">Ask</button>
        </form>
        <div className={s.askChips}>
          {suggestions.map(q => <Link key={q} href={`/ask?q=${encodeURIComponent(q)}`} className={s.askChip}>{q}</Link>)}
        </div>
      </div>
    </Card>
  );
}

// ─── Loop ────────────────────────────────────────────────────

export async function AgingCard({ ctx }: CardProps) {
  const a = await D.loadAging(ctx);
  const max = Math.max(1, ...a.map(x => x.n));
  const colors = ["var(--brown-30)", "var(--brown-50)", "var(--amber)", "var(--rust)"];
  const total = a.reduce((n, x) => n + x.n, 0);
  return (
    <Card>
      <CardHead title={<>Open requests by age <Info>How long each open request has waited since it came in, and the ARR of the accounts in each group. Right now, whatever the range.</Info></>} after={<Pill ring>{total} open</Pill>} />
      <div className="card-body">
        {total === 0 ? <Empty>No open requests.</Empty> : (
          <ChartOrTable label="Open requests by age" head={["Age", "Open", "ARR"]} rows={a.map(x => [x.label, x.n, formatArr(x.arr, "", "$0")])} chart={
            <div className={s.columns}>
              {a.map((x, i) => (
                <Link key={x.key} href={requestsHref(ctx.s, "aged", { age: x.key })} className={s.column} aria-label={`${x.label}: ${x.n} open, ${formatArr(x.arr, " ARR", "$0 ARR")}`}>
                  <span className={s.columnBar}><span style={{ height: `${(x.n / max) * 100}%`, background: colors[i] }} /></span>
                  <span className={s.num}>{x.n}</span>
                  <span className="text-xs muted">{x.label}</span>
                  <span className="text-xs fw-med">{formatArr(x.arr, "", "$0")}</span>
                </Link>
              ))}
            </div>
          } />
        )}
      </div>
    </Card>
  );
}

export async function OldestCard({ ctx }: CardProps) {
  const list = await D.loadOldestWaiting(ctx);
  return (
    <Card>
      <CardHead title={<>Waiting longest for a first reply <Info>Open requests nobody on the team has answered yet, oldest first.</Info></>} />
      <div className="card-body col gap-1">
        {list.length === 0 ? <Empty>Every open request has a reply.</Empty> : list.map(r => {
          const days = Math.floor((ctx.now.getTime() - new Date(r.at).getTime()) / 86_400_000);
          return (
            <div key={r.shortId} data-gone={`/thread/${r.shortId}`} className={s.row}>
              <Link href={`/thread/${r.shortId}`} className={s.rowLeft}>
                <span className={s.age} data-old={days >= 7 ? "" : undefined}>{days < 1 ? "today" : `${days}d`}</span>
                <span className="truncate fw-med">{r.title}</span>
              </Link>
              <span className={s.rowRight}><span className="muted">{r.account} · {formatArr(r.arr, "", "$0")}</span><Link href={`/thread/${r.shortId}`} className="btn sm">Reply</Link></span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

export async function SpreadCard({ ctx }: CardProps) {
  const [bins, k] = await Promise.all([D.loadSpread(ctx), D.loadKpis(ctx, 24)]);
  const total = bins.reduce((a, b) => a + b, 0);
  const max = Math.max(1, ...bins);
  return (
    <Card>
      <CardHead title={<>Time to outcome, spread <Info>How long it took, for requests from the range that reached an outcome. p50 is the median. p90 is how long the slowest tenth waited.</Info></>} after={<Pill ring>p50 {dur(k.loop.cur)} · p90 {dur(k.loop.p90)}</Pill>} />
      <div className="card-body">
        {total === 0 ? <Empty>Nothing closed in this range yet.</Empty> : (
          <ChartOrTable label="Loop time spread" head={["Took", "Loops"]} rows={D.SPREAD_BINS.map((b, i) => [b.label, bins[i]])} chart={
            <div className={s.columns}>
              {D.SPREAD_BINS.map((b, i) => (
                <div key={b.label} className={s.column}>
                  <span className={s.columnBar}><span style={{ height: `${(bins[i] / max) * 100}%`, background: i >= 5 ? "var(--rust)" : "var(--accent)" }} /></span>
                  <span className={s.num}>{bins[i]}</span>
                  <span className="text-xs muted">{b.label}</span>
                </div>
              ))}
            </div>
          } />
        )}
      </div>
    </Card>
  );
}

export async function TargetCard({ ctx, canManage, targetHours }: CardProps & { targetHours: number }) {
  const k = await D.loadKpis(ctx, targetHours);
  const pct = k.target.of ? Math.round((k.target.within / k.target.of) * 100) : null;
  const decided = k.decided.of ? Math.round((k.decided.n / k.decided.of) * 100) : null;
  return (
    <Card>
      <CardHead title="Reply target and decisions" />
      <div className={`card-body ${s.twoUp}`}>
        <div className="col gap-2">
          <span className="eyebrow">Answered within target <Info>Share of requests from the range whose first reply came within the target. Admins and PMs can change the target.</Info></span>
          <span className={s.ringRow}>
            <svg width="64" height="64" viewBox="0 0 36 36" aria-hidden>
              <circle cx="18" cy="18" r="15" fill="none" stroke="var(--hair)" strokeWidth="5" />
              {pct != null && <circle cx="18" cy="18" r="15" fill="none" stroke={pct >= 80 ? "var(--green)" : pct >= 50 ? "var(--amber)" : "var(--rust)"} strokeWidth="5" strokeDasharray={`${(pct / 100) * 94.2} 94.2`} transform="rotate(-90 18 18)" />}
            </svg>
            <span className="col gap-1">
              <span className="serif" style={{ fontSize: 28 }}>{pct == null ? "—" : `${pct}%`}</span>
              <span className="row gap-2 center text-xs muted">within <TargetPicker hours={targetHours} canManage={canManage} /></span>
            </span>
          </span>
          <span className="text-xs muted">{k.target.of ? `${k.target.within} of ${k.target.of} answered` : "none answered yet"}</span>
        </div>
        <div className="col gap-2">
          <span className="eyebrow">Decision rate <Info>Share of requests from the range that got a decision: planned, in progress, shipped, declined, set aside or resolved.</Info></span>
          <Link href={requestsHref(ctx.s, "decided")} className="serif" style={{ fontSize: 28, textDecoration: "none", color: "inherit" }}>{decided == null ? "—" : `${decided}%`}</Link>
          {k.decided.of > 0 && (
            <>
              <span className={s.stack}>
                <span style={{ flexGrow: k.decided.shipped, background: "var(--green)" }} />
                <span style={{ flexGrow: k.decided.planned, background: "var(--accent)" }} />
                <span style={{ flexGrow: k.decided.declined, background: "var(--rust)" }} />
                <span style={{ flexGrow: Math.max(0, k.decided.of - k.decided.n), background: "var(--hair-strong)" }} />
              </span>
              <span className="text-xs muted">Shipped {k.decided.shipped} · Planned or in progress {k.decided.planned} · Declined {k.decided.declined} · Open {k.decided.of - k.decided.n}</span>
            </>
          )}
          <Link href="/insights/decisions" className="text-xs">Why we said no →</Link>
        </div>
      </div>
    </Card>
  );
}

export async function TeamCard({ ctx }: CardProps) {
  const rows = await D.loadTeam(ctx);
  if (!rows.length) return null;
  return (
    <Card>
      <CardHead title={<>By teammate <Info>Open requests assigned to each person now, their median first reply and the requests they closed during the range.</Info></>} />
      <div className={`card-body ${s.tableWrap}`}>
        <table className={s.table}>
          <thead><tr><th scope="col">Person</th><th scope="col">Open now</th><th scope="col">First reply</th><th scope="col">Closed</th></tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id ?? "none"}>
                <th scope="row"><Link href={insightsHref(ctx.s, { assignee: r.id ?? "none" })}>{r.name}</Link></th>
                <td>{r.open}</td><td>{r.respN ? dur(r.resp) : "—"}</td><td>{r.closed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

const TIER_NAMES: Record<string, string> = { enterprise: "Enterprise ($100k+)", mid: "Mid-market ($10k+)", smb: "SMB", none: "No ARR" };

export async function SegmentCard({ ctx, seg, fields }: CardProps & { seg: string; fields: Array<{ id: string; label: string }> }) {
  const options = [
    ...(ctx.hideArr ? [] : [{ value: "tier", label: "By account tier" }]),
    { value: "queue", label: "By team" },
    ...fields.map(f => ({ value: `field:${f.id}`, label: `By ${f.label}` })),
  ];
  const pick = options.find(o => o.value === seg)?.value ?? options[0].value;
  const rows = await D.loadLoopBySegment(ctx, pick as D.SegmentSplit);
  const name = (k: string) => !k ? (pick === "queue" ? "No team" : "Not set") : pick === "tier" ? (TIER_NAMES[k] ?? k) : k;
  const pct = (a: number, b: number) => b ? `${Math.round((a / b) * 100)}%` : "\u2014";
  return (
    <Card>
      <CardHead title={<>Reply speed by segment <Info>For requests from the range: median time to the first team reply, median time to a decision, and how many closed requests told the customer.</Info></>} after={<SegmentPick value={pick} options={options} />} />
      <div className={`card-body ${s.tableWrap}`}>
        {!rows.length ? <Empty>No requests in this range.</Empty> : (
          <table className={s.table}>
            <thead><tr><th scope="col">Segment</th><th scope="col">Requests</th><th scope="col">First reply</th><th scope="col">Decision</th><th scope="col">Customer told</th></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.key || "none"}>
                  <th scope="row">{name(r.key)}</th>
                  <td>{r.n}</td><td>{r.respN ? dur(r.resp) : "\u2014"}</td><td>{r.decideN ? dur(r.decide) : "\u2014"}</td>
                  <td>{r.closed ? `${pct(r.told, r.closed)} of ${r.closed}` : "\u2014"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Card>
  );
}

export async function StatusCard({ ctx }: CardProps) {
  const rows = await D.loadStatusArr(ctx);
  const by = new Map(rows.map(r => [r.status, r]));
  const list = STATUS_ORDER.filter(st => (by.get(st)?.n ?? 0) > 0).map(st => by.get(st)!);
  const max = Math.max(1, ...list.map(r => r.n));
  const total = list.reduce((n, r) => n + r.n, 0);
  return (
    <Card>
      <CardHead title="Status breakdown" after={<Pill ring>{total} {total === 1 ? "request" : "requests"}</Pill>} />
      <div className="card-body">
        {total === 0 ? <Empty>No requests in this range.</Empty> : (
          <ChartOrTable label="Status breakdown" head={["Status", "Requests", "ARR"]} rows={list.map(r => [STATUS_LABELS[r.status as Status] ?? r.status, r.n, formatArr(r.arr, "", "$0")])} chart={
            <div className="col gap-2">
              {list.map(r => (
                <Link key={r.status} href={requestsHref(ctx.s, "status", { status: r.status })} className={s.barRow}>
                  <span className={s.barLabel}><StatusPill status={r.status as Status} /></span>
                  <Bar pct={(r.n / max) * 100} color={STATUS_COLOR[r.status]} />
                  <span className={s.num}>{r.n}</span>
                </Link>
              ))}
            </div>
          } />
        )}
      </div>
    </Card>
  );
}

// ─── Revenue ─────────────────────────────────────────────────

export async function StatusArrCard({ ctx }: CardProps) {
  const rows = await D.loadStatusArr(ctx);
  const groups = [
    { key: "open", label: "Open", st: ["open", "review", "deferred"], color: "color-mix(in oklab, var(--text) 42%, transparent)" },
    { key: "planned", label: "Planned", st: ["planned"], color: "var(--accent)" },
    { key: "progress", label: "In progress", st: ["progress"], color: "#7C98FF" },
    { key: "shipped", label: "Shipped", st: ["shipped"], color: "var(--green)" },
    { key: "declined", label: "Declined", st: ["declined"], color: "var(--rust)" },
  ].map(g => ({ ...g, arr: rows.filter(r => g.st.includes(r.status)).reduce((n, r) => n + r.arr, 0), n: rows.filter(r => g.st.includes(r.status)).reduce((n, r) => n + r.n, 0) }));
  const total = groups.reduce((n, g) => n + g.arr, 0);
  return (
    <Card>
      <CardHead title={<>ARR by status <Info>For requests from the range: the ARR of the accounts behind each status (merged duplicates included). An account with requests in two statuses counts in both.</Info></>} />
      <div className="card-body col gap-3">
        {total === 0 ? <Empty>No revenue-tagged requests in this range.</Empty> : (
          <>
            <span className={s.stack} style={{ height: 16 }}>
              {groups.filter(g => g.arr > 0).map(g => <span key={g.key} title={`${g.label}: ${formatArr(g.arr, "", "$0")}`} style={{ flexGrow: g.arr, background: g.color }} />)}
            </span>
            <div className={s.legendGrid}>
              {groups.map(g => (
                <Link key={g.key} href={requestsHref(ctx.s, "status", { status: g.st.join(",") })} className={s.legendItem}>
                  <i style={{ background: g.color }} /><span>{g.label}</span><span className="fw-med">{formatArr(g.arr, "", "$0")}</span><span className="muted text-xs">{g.n}</span>
                </Link>
              ))}
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

export async function TopAccountsCard({ ctx }: CardProps) {
  const rows = await D.loadTopAccounts(ctx);
  return (
    <Card>
      <CardHead title={<>Top accounts <Info>Accounts with open requests or new requests in this view, highest ARR first. The line shows their requests per week over 12 weeks.</Info></>} />
      <div className={`card-body ${s.tableWrap}`}>
        {rows.length === 0 ? <Empty>No accounts in this view.</Empty> : (
          <table className={s.table}>
            <thead><tr><th scope="col">Account</th><th scope="col">ARR</th><th scope="col">Open</th><th scope="col">New</th><th scope="col">Last contact</th><th scope="col">12 weeks</th></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id}>
                  <th scope="row"><Link href={insightsHref(ctx.s, { account: r.id })}>{r.name}</Link></th>
                  <td>{formatArr(r.arr, "", "—")}</td><td>{r.open}</td><td>{r.fresh}</td>
                  <td>{r.last ? formatDate(r.last) : "—"}</td>
                  <td><Spark values={r.spark} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Card>
  );
}

export async function ShippedMonthCard({ ctx }: CardProps) {
  const rows = await D.loadShippedByMonth(ctx);
  const max = Math.max(1, ...rows.map(r => r.arr));
  const total = rows.reduce((n, r) => n + r.n, 0);
  const label = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });
  return (
    <Card>
      <CardHead title={<>Shipped ARR by month <Info>The ARR of the accounts behind the requests that shipped each month, each account once a month.</Info></>} />
      <div className="card-body">
        {total === 0 ? <Empty>Nothing shipped in this period yet.</Empty> : (
          <ChartOrTable label="Shipped ARR by month" head={["Month", "Shipped", "ARR"]} rows={rows.map(r => [label(r.month), r.n, formatArr(r.arr, "", "$0")])} chart={
            <div className={s.columns}>
              {rows.map(r => (
                <div key={r.month} className={s.column} title={`${label(r.month)}: ${r.n} shipped, ${formatArr(r.arr, " ARR", "$0 ARR")}`}>
                  <span className={s.columnBar}><span style={{ height: `${(r.arr / max) * 100}%`, background: "var(--green)" }} /></span>
                  <span className="text-xs fw-med">{r.arr ? formatArr(r.arr, "", "$0") : ""}</span>
                  <span className="text-xs muted">{label(r.month)}</span>
                </div>
              ))}
            </div>
          } />
        )}
      </div>
    </Card>
  );
}

export async function ShippedListCard({ ctx }: CardProps) {
  const sh = await D.loadShipped(ctx);
  return (
    <Card>
      <CardHead title="Shipped for customers" after={<Pill ring>{formatArr(sh.arr, " ARR", "$0 ARR")}</Pill>} />
      <div className="card-body col gap-1">
        {sh.list.length === 0 ? <Empty action={<Link href="/inbox" className={s.linkBtn}>Open the inbox</Link>}>Nothing shipped in this range. Move a request to Shipped to see its ARR here.</Empty> : (
          <>
            <p className={s.note}>{sh.list.length} {sh.list.length === 1 ? "request" : "requests"} shipped for {sh.accounts} {sh.accounts === 1 ? "account" : "accounts"}.</p>
            {sh.list.slice(0, 6).map(r => (
              <RowLink key={r.shortId} href={`/thread/${r.shortId}`}
                left={<><span className="mono text-xs muted">{r.shortId}</span><span className="truncate fw-med">{r.title}</span></>}
                right={<><span className="muted">{r.accounts} {r.accounts === 1 ? "account" : "accounts"}</span><span className="mono">{formatArr(r.arr, "", "$0")}</span></>} />
            ))}
            {sh.list.length > 6 && <Link href={requestsHref(ctx.s, "shipped")} className={s.linkBtn}>See all {sh.list.length}</Link>}
          </>
        )}
      </div>
    </Card>
  );
}

export async function QuietCard({ ctx, q, empty }: CardProps) {
  const rows = await D.loadQuiet(ctx);
  if (!rows.length) return <Quiet q={q} empty={empty} />;
  return (
    <Card>
      <CardHead title={q ?? <>Quiet high-ARR accounts <Info>Paying accounts with no feedback in 60 days, highest ARR first. A big account going silent can be a churn signal.</Info></>} />
      <div className="card-body col gap-1">
        {rows.map(r => (
          <RowLink key={r.id} href={`/accounts/${r.id}`}
            left={<span className="fw-med truncate">{r.name}</span>}
            right={<><span className="mono">{formatArr(r.arr, "", "$0")}</span><span className="muted">{r.lastFeedback ? `last feedback ${formatDate(r.lastFeedback)}` : "never sent feedback"}{r.lastUse ? ` · last active ${formatDate(r.lastUse)}` : ""}</span></>} />
        ))}
      </div>
    </Card>
  );
}

export async function AtRiskCard({ ctx }: CardProps) {
  const sig = await riskSignals(ctx);
  const list = atRiskAccounts(sig).slice(0, 8);
  if (!list.length) return null;
  return (
    <Card>
      <CardHead title={<>Accounts at risk <Info>High-ARR accounts trending negative on sentiment, or with open severe issues. Cloud AI.</Info></>} after={<Pill ring>{ctx.hideArr ? `${HIDDEN_ARR} ARR` : formatArr(atRiskArrCents(sig), " ARR", "$0 ARR")}</Pill>} />
      <div className="card-body col gap-1">
        {list.map(a => (
          <RowLink key={a.accountId} href={insightsHref(ctx.s, { account: a.accountId })}
            left={<><span className={s.riskDot} data-level={a.riskLevel} aria-hidden /><span className="text-xs fw-med" style={{ textTransform: "capitalize" }}>{a.riskLevel}</span><span className="truncate fw-med">{a.name}</span></>}
            right={<><span className="mono">{formatArr(a.arrCents)}</span>{a.sentimentTrend != null && <span style={{ color: a.sentimentTrend < 0 ? "var(--rust-deep)" : "var(--green-deep)" }}>{a.sentimentTrend < 0 ? "↓" : "↑"} {a.sentimentTrend.toFixed(2)}</span>}{a.openCount > 0 && <span>{a.openCount} open</span>}</>} />
        ))}
      </div>
    </Card>
  );
}

export async function TierCard({ ctx }: CardProps) {
  const rows = await D.loadTiers(ctx);
  const order = ["enterprise", "mid", "smb", "none"];
  const shades: Record<string, string> = { enterprise: "var(--text)", mid: "color-mix(in oklab, var(--text) 74%, transparent)", smb: "color-mix(in oklab, var(--text) 48%, transparent)", none: "color-mix(in oklab, var(--text) 24%, transparent)" };
  const list = order.map(k => ({ k, n: rows.find(r => r.tier === k)?.n ?? 0 })).filter(x => x.n > 0);
  const total = list.reduce((n, x) => n + x.n, 0);
  return (
    <Card>
      <CardHead title="Requests by account tier" />
      <div className="card-body col gap-3">
        {total === 0 ? <Empty>No requests in this range.</Empty> : (
          <>
            <span className={s.stack} style={{ height: 14 }}>{list.map(x => <span key={x.k} style={{ flexGrow: x.n, background: shades[x.k] }} />)}</span>
            <div className="col gap-1">
              {list.map(x => (
                <RowLink key={x.k} href={insightsHref(ctx.s, { tier: x.k as Scope["tier"] })}
                  left={<><i className={s.swatch} style={{ background: shades[x.k] }} />{TIER_LABEL[x.k]}</>}
                  right={<span className="muted">{x.n} · {Math.round((x.n / total) * 100)}%</span>} />
              ))}
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

// ─── One customer ────────────────────────────────────────────

export async function AccountHeadCard({ ctx }: CardProps) {
  const a = await D.loadAccountHead(ctx);
  if (!a) return null;
  const slower = a.loopN > 0 && a.wsLoop > 0 ? a.loop / a.wsLoop : null;
  return (
    <Card>
      <div className={`card-body ${s.acct}`}>
        <div className="col gap-1">
          <span className="eyebrow">Customer</span>
          <Link href={`/accounts/${a.id}`} className={s.acctName}>{a.name}</Link>
          <span className="text-sm muted">{formatArr(a.arr, " ARR", "ARR not set")} · {a.people} {a.people === 1 ? "person" : "people"} · last contact {a.last ? formatDate(a.last) : "never"}</span>
        </div>
        <div className={s.acctStats}>
          <Link href={requestsHref(ctx.s, "open")}><span className="serif">{a.open}</span><span className="text-xs muted">open requests</span></Link>
          <span>
            <span className="serif" style={{ color: slower && slower > 1.2 ? "var(--rust-deep)" : undefined }}>{dur(a.loop)}</span>
            <span className="text-xs muted">time to outcome (all: {dur(a.wsLoop)})</span>
          </span>
          <Link href={requestsHref(ctx.s, "shipped")}><span className="serif">{a.shipped}</span><span className="text-xs muted">shipped for them</span></Link>
          <Link href={requestsHref(ctx.s, "new")}><span className="serif">{a.requests}</span><span className="text-xs muted">requests</span></Link>
        </div>
      </div>
    </Card>
  );
}

const EVENT_TEXT: Record<string, string> = { asked: "Asked", replied: "We replied", told: "Told the outcome" };

export async function TimelineCard({ ctx }: CardProps) {
  const ev = await D.loadTimeline(ctx);
  if (!ctx.s.account) return null;
  return (
    <Card>
      <CardHead title="Account timeline" after={<Pill ring>{rangeLabel(ctx.s.range)}</Pill>} />
      <div className="card-body">
        {ev.length === 0 ? <Empty>Nothing happened with this account in the range.</Empty> : (
          <ol className={s.timeline}>
            {ev.map((e, i) => (
              <li key={i} data-gone={`/thread/${e.shortId}`} data-kind={e.kind} data-status={e.status}>
                <span className={s.tlDot} aria-hidden />
                <span className="text-xs muted">{formatDate(e.at)}</span>
                <span className="text-sm">{e.kind === "status" ? `Moved to ${STATUS_LABELS[e.status as Status] ?? e.status}` : EVENT_TEXT[e.kind]}{e.kind === "told" && e.status ? ` (${STATUS_LABELS[e.status as Status] ?? e.status})` : ""}</span>
                <Link href={`/thread/${e.shortId}`} className="text-sm truncate">{e.title}</Link>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Card>
  );
}

// ─── Themes ──────────────────────────────────────────────────

export async function ThemesCard({ ctx, q }: CardProps) {
  const t = await D.loadThemes(ctx);
  const max = Math.max(1, ...t.rows.map(r => r.cur));
  const arrow = (r: D.ThemeRow) => {
    if (!ctx.s.range.since || (!r.prev && !r.cur)) return null;
    if (!r.prev) return { text: "new", tone: "muted" as Tone };
    const ch = (r.cur - r.prev) / r.prev;
    if (Math.abs(ch) < 0.1) return { text: "flat", tone: "muted" as Tone };
    return { text: `${ch > 0 ? "▲" : "▼"} ${Math.round(Math.abs(ch) * 100)}%`, tone: (ch > 0 ? "bad" : "good") as Tone };
  };
  return (
    <Card>
      <CardHead title={q ?? <>Top themes <Info>{t.from === "map" ? "Requests per theme on your product map (each theme counts its areas), with the change from the period before." : "Requests per roadmap item, with the change from the period before. Draw a product map to see themes."}</Info></>} after={<Pill ring>{t.from === "map" ? "product map" : "roadmap items"}</Pill>} />
      <div className="card-body col gap-1">
        {t.rows.length === 0 ? <Empty action={<Link href={t.from === "map" ? "/inbox" : "/areas"} className={s.linkBtn}>{t.from === "map" ? "Open the inbox" : "Map your product"}</Link>}>No themed requests in this range yet.</Empty> : t.rows.map(r => (
          <Link key={r.id} href={insightsHref(ctx.s, t.from === "map" ? { area: r.id } : { initiative: r.id })} className={s.barRow}>
            <span className={s.barLabel}>{r.name}</span>
            <Bar pct={(r.cur / max) * 100} color="var(--brown-65)" />
            <span className={s.num}>{r.cur}</span>
            <span className={s.barSub}><Delta d={arrow(r)} /></span>
          </Link>
        ))}
      </div>
    </Card>
  );
}

// ─── Biggest changes ─────────────────────────────────────────

export async function MoversCard({ ctx }: CardProps) {
  const m = await D.loadMoverCounts(ctx);
  const movers = rankMovers(m.rows, 8);
  const unit = m.from === "map" ? "area" : "initiative";
  return (
    <Card>
      <CardHead title={<>Biggest changes <Info>{`Requests per ${unit} against the period before. "Clear change" means a split this uneven would happen by chance less than 1 time in 20.`}</Info></>} />
      <div className="card-body col gap-1">
        {!m.hasPrev ? <Empty>Pick a date range to compare with the period before.</Empty>
          : movers.length === 0 ? <Empty>No {unit} moved enough to compare yet.</Empty>
          : movers.map(r => (
            <Link key={r.id} href={insightsHref(ctx.s, m.from === "map" ? { area: r.id } : { initiative: r.id })} className={s.moverRow}>
              <span className={s.barLabel}>{r.name}</span>
              <span className={s.num}>{r.prev} → {r.cur}</span>
              <span className={s.delta} style={{ color: r.significant ? TONE[r.cur > r.prev ? "bad" : "good"] : TONE.muted }}>{changeText(r.cur, r.prev)}</span>
              {r.significant ? <Pill>Clear change</Pill> : <span className="text-xs muted">Could be noise</span>}
            </Link>
          ))}
      </div>
    </Card>
  );
}

export async function HeatmapCard({ ctx }: CardProps) {
  const h = await D.loadHeatmap(ctx);
  if (!h.rows.length) return null;
  const max = Math.max(1, ...h.rows.flatMap(r => r.cells));
  const col = (c: string) => (h.unit === "week" ? formatDate(c, { utc: true }) : new Date(`${c}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }));
  return (
    <Card>
      <CardHead title={<>Product areas over time <Info>Requests per product area per {h.unit}. Darker means more.</Info></>} />
      <div className={`card-body ${s.tableWrap}`}>
        <table className={s.heat}>
          <thead><tr><th scope="col">Area</th>{h.cols.map(c => <th key={c} scope="col">{col(c)}</th>)}</tr></thead>
          <tbody>
            {h.rows.map(r => (
              <tr key={r.id}>
                <th scope="row"><Link href={insightsHref(ctx.s, { area: r.id })}>{r.name}</Link></th>
                {r.cells.map((n, i) => <td key={i} style={{ background: n ? `rgba(29,85,64,${0.12 + (n / max) * 0.78})` : undefined, color: n / max > 0.55 ? "#fff" : undefined }}>{n || ""}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export async function MixCard({ ctx }: CardProps) {
  const m = await D.loadMix(ctx);
  const tt = m.types.reduce((n, x) => n + x.n, 0);
  const st = m.sources.reduce((n, x) => n + x.n, 0);
  const smax = Math.max(1, ...m.sources.map(x => x.n));
  return (
    <Card>
      <CardHead title="By type and source" />
      <div className={`card-body ${s.twoUp}`}>
        <div className="col gap-2">
          <span className="eyebrow">Type</span>
          {tt === 0 ? <span className="text-sm muted">None in this range.</span> : m.types.map(x => (
            <RowLink key={x.key} href={insightsHref(ctx.s, { type: x.key })}
              left={<><i className={s.swatch} style={{ background: TYPE_COLOR[x.key] }} />{TYPE_LABEL[x.key] ?? x.key}</>}
              right={<span className="muted">{x.n} · {Math.round((x.n / tt) * 100)}%</span>} />
          ))}
        </div>
        <div className="col gap-2">
          <span className="eyebrow">Source</span>
          {st === 0 ? <span className="text-sm muted">None in this range.</span> : m.sources.map(x => (
            <Link key={x.key} href={insightsHref(ctx.s, { source: x.key })} className={s.barRow}>
              <span className={s.barLabel}>{sourceLabel(x.key)}</span>
              <Bar pct={(x.n / smax) * 100} />
              <span className={s.num}>{x.n}</span>
            </Link>
          ))}
        </div>
      </div>
    </Card>
  );
}

export async function SeverityCard({ ctx, aiEntitled }: CardProps & { aiEntitled: boolean }) {
  const rows = await D.loadSeverity(ctx);
  const total = rows.reduce((n, r) => n + r.critical + r.high + r.medium + r.low + r.none, 0);
  if (!total) return null;
  const max = Math.max(1, ...rows.map(r => r.critical + r.high + r.medium + r.low + r.none));
  const parts = [
    { k: "critical", label: "Critical", color: "var(--rust-deep)" }, { k: "high", label: "High", color: "var(--rust)" },
    { k: "medium", label: "Medium", color: "var(--amber)" }, { k: "low", label: "Low", color: "var(--brown-30)" },
    { k: "none", label: aiEntitled ? "Not rated" : "Bugs", color: aiEntitled ? "var(--hair-strong)" : "var(--rust)" },
  ] as const;
  const shown = parts.filter(p => rows.some(r => r[p.k] > 0));
  const label = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  return (
    <Card>
      <CardHead title={<>Bugs by month{aiEntitled ? " and severity" : ""} <Info>{aiEntitled ? "Bug reports per month, split by the severity Cloud AI gave each one." : "Bug reports per month. Cloud AI adds a severity to each one."}</Info></>} />
      <div className="card-body">
        <ChartOrTable label="Bugs by month" head={["Month", ...shown.map(p => p.label)]} rows={rows.map(r => [label(r.month), ...shown.map(p => r[p.k])])} chart={
          <>
            {shown.length > 1 && <div className={s.legend}>{shown.map(p => <span key={p.k}><i style={{ background: p.color }} />{p.label}</span>)}</div>}
            <div className={s.columns}>
              {rows.map(r => {
                const n = r.critical + r.high + r.medium + r.low + r.none;
                return (
                  <div key={r.month} className={s.column} title={`${label(r.month)}: ${n} bugs`}>
                    <span className={s.columnBar}><span className={s.colStackV} style={{ height: `${(n / max) * 100}%` }}>
                      {shown.map(p => r[p.k] > 0 && <span key={p.k} style={{ flexGrow: r[p.k], background: p.color }} />)}
                    </span></span>
                    <span className={s.num}>{n || ""}</span>
                    <span className="text-xs muted">{label(r.month)}</span>
                  </div>
                );
              })}
            </div>
          </>
        } />
      </div>
    </Card>
  );
}

export async function ImpactCard({ ctx }: CardProps) {
  const rows = await D.loadImpact(ctx);
  if (!rows.length) return null;
  return (
    <Card>
      <CardHead title={<>Did it work? <Info>For shipped roadmap items with tracked events: accounts using the feature in the 30 days before and after it shipped.</Info></>} />
      <div className="card-body col gap-3">
        {rows.map(r => {
          const max = Math.max(1, r.before, r.after);
          return (
            <Link key={r.id} href={`/initiatives/${r.id}`} className={s.impact}>
              <span className="fw-med">{r.name} <span className="muted text-xs">shipped {formatDate(r.shippedAt)}</span></span>
              <span className={s.barRow}><span className={s.barLabel}>Before</span><Bar pct={(r.before / max) * 100} /><span className={s.num}>{r.before}</span></span>
              <span className={s.barRow}><span className={s.barLabel}>After</span><Bar pct={(r.after / max) * 100} color="var(--green)" /><span className={s.num}>{r.after}</span></span>
            </Link>
          );
        })}
      </div>
    </Card>
  );
}

export async function EmergingCard({ ctx, canManage }: CardProps) {
  const topics = await D.loadEmerging(ctx);
  return (
    <Card>
      <CardHead title={<>Emerging topics <Info>Requests from the last 4 weeks that belong to no roadmap item, grouped by what they say. Make one a roadmap item to track it. Cloud AI.</Info></>} after={<Pill ring>AI</Pill>} />
      <div className="card-body col gap-2">
        {topics.length === 0 ? <Empty>No new topics. Every cluster of recent requests already has a roadmap item.</Empty> : topics.map(t => (
          <div key={t.name} className={s.topic}>
            <div className="col gap-1" style={{ minWidth: 0 }}>
              <span className="fw-med truncate">{t.name}</span>
              <span className="text-xs muted">{t.size} requests{t.recent ? ` · ${t.recent} this week` : ""} · {t.titles.slice(1, 3).join(" · ")}</span>
            </div>
            <MakeInitiative name={t.name} shortIds={t.shortIds} canManage={canManage} />
          </div>
        ))}
      </div>
    </Card>
  );
}

export async function SentimentCard({ ctx }: CardProps) {
  const rows = await D.loadSentiment(ctx);
  const withData = rows.filter(r => r.avg != null);
  if (withData.length < 2) return null;
  const last = withData[withData.length - 1].avg!, first = withData[0].avg!;
  const d = last - first;
  return (
    <Card>
      <CardHead title={<>Sentiment <Info>The average tone of requests, from −1 (upset) to 1 (happy), as Cloud AI read them.</Info></>} after={<Pill ring><span style={{ color: d < -0.05 ? "var(--rust-deep)" : d > 0.05 ? "var(--green-deep)" : undefined }}>{d < 0 ? "▼" : "▲"} {Math.abs(d).toFixed(2)}</span></Pill>} />
      <div className="card-body">
        <LineChart label="Average sentiment over time" points={rows.map(r => ({ label: formatDate(r.start, { utc: true }), v: r.avg }))} />
      </div>
    </Card>
  );
}
