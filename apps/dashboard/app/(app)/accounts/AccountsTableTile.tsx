import type { ReactNode } from "react";
import Link from "next/link";
import { Avatar, Card, Ic, Pill } from "@crumb/ui";
import { db, accounts } from "@crumb/db";
import { eq, sql } from "drizzle-orm";
import { getActiveWorkspace } from "@/lib/server";
import { hasFeature, usageAnalyticsAllowed } from "@/lib/entitlements";
import { accountRiskSignals, highRiskArrCents } from "@/lib/insights/churn";
import { riskReasons, riskWord } from "@/lib/insights/risk-words";
import { daysUntil, withinDays } from "@/lib/pipeline";
import { arrSums } from "@/lib/arr-sum";
import { lastTurnSideSql, loopOpenSql } from "@/lib/loop-sql";
import { formatArr } from "@/lib/priority";
import { getPerms } from "@/lib/permissions-server";
import { can } from "@/lib/permissions";
import { maskArrDeep, maskOne } from "@/lib/arr-mask";
import { formatDate, formatMonth } from "@/lib/timefmt";
import { Info } from "../insights/charts";
import { accountUsageSignals } from "@/lib/usage/signals";
import type { AccountsViewKey } from "./AccountsView";
import { firstLetter } from "@/lib/cut";

// Account · ARR (bar + value) · Renews (or Since, when no renewal is known) · Open · [Active]
// The column tracks live in globals.css (`.accounts-row`) so a phone media
// query can reflow the row into a card without fighting an inline grid. The
// `--usage` variant adds the "Active" column when usage analytics is enabled.

// Compact "time since" for the Last active column — "3d", "2w", or "—".
function fmtActive(d: Date | null): string {
  if (!d) return "—";
  const ms = Date.now() - d.getTime();
  if (ms < 60_000) return "now";
  const units: Array<[string, number]> = [
    ["w", 1000 * 60 * 60 * 24 * 7],
    ["d", 1000 * 60 * 60 * 24],
    ["h", 1000 * 60 * 60],
    ["m", 1000 * 60],
  ];
  for (const [u, mss] of units) if (ms >= mss) return `${Math.floor(ms / mss)}${u}`;
  return "now";
}

// NOTE: correlated subqueries are written with fully table-qualified raw column
// refs (account_users.account_id = accounts.id). Interpolating drizzle column
// objects (`${accounts.id}`) renders them UNQUALIFIED ("id"), which silently
// resolves to the inner table and breaks the correlation (always 0).
async function loadAccounts(workspaceId: string) {
  const userCount = sql<number>`(
    SELECT COUNT(*)::int FROM account_users
    WHERE account_users.account_id = accounts.id
  )`.as("user_count");
  // A request merged into another one counts as that one, once per customer. Open = not
  // closed, Set aside included: the same set as the inbox (lib/loop-sql).
  const openCount = sql<number>`(
    SELECT COUNT(DISTINCT h.id)::int FROM items g JOIN items h ON h.id = COALESCE(g.merged_into_id, g.id)
    WHERE g.account_id = accounts.id AND ${loopOpenSql(sql`h.status`)}
  )`.as("open_count");
  // Open requests where the customer waits for an answer: the same rows as the
  // inbox's two "Needs ... reply" views together (lib/loop.ts), so the two pages agree.
  const awaitingCount = sql<number>`(
    SELECT COUNT(*)::int FROM items i
    WHERE i.account_id = accounts.id AND i.merged_into_id IS NULL
      AND ${loopOpenSql(sql`i.status`)}
      AND ${lastTurnSideSql(sql`i.id`)} IS DISTINCT FROM 'vendor'
  )`.as("awaiting_count");

  return db
    .select({
      id: accounts.id,
      name: accounts.name,
      arrCents: accounts.arrCents,
      level: accounts.level,
      parentId: accounts.parentAccountId,
      // Its ARR with everything under it, counted once (migration 0060).
      rollupCents: sql<string>`crumb_account_rollup(${accounts.id})`.mapWith(Number),
      since: accounts.since,
      renewalDate: accounts.renewalDate,
      userCount,
      openCount,
      awaitingCount,
    })
    .from(accounts)
    .where(eq(accounts.workspaceId, workspaceId))
    .orderBy(sql`${accounts.arrCents} DESC`);
}

// Feedback health → a colored dot. Red when high-value work is waiting on us.
function health(openCount: number, awaitingCount: number): { color: string; label: string } {
  if (awaitingCount > 0) return { color: "var(--err-text)", label: `${awaitingCount} ${awaitingCount === 1 ? "needs" : "need"} a reply` };
  if (openCount > 0) return { color: "var(--amber)", label: `${openCount} open` };
  return { color: "var(--green)", label: "Nothing open" };
}

function Kpi({ label, value }: { label: ReactNode; value: string }) {
  return (
    <div className="kpi" style={{ minWidth: 0 }}>
      <span className="num">{value}</span>
      <span className="lbl">{label}</span>
    </div>
  );
}

/** "in 21d" for a renewal in the next 90 days: soon enough to plan around. */
function soonLabel(d: Date, now: number): string | null {
  const days = daysUntil(d.getTime(), now);
  return days !== null && days >= 0 && days <= 90 ? (days === 0 ? "today" : `in ${days}d`) : null;
}

const LEVEL_LABEL: Record<string, string> = { parent: "Parent group", location: "Location" };

/** Rows in tree order (roots by rolled-up ARR, each followed by what's under it), with their depth. */
function treeOrder<R extends { id: string; parentId: string | null; rollupCents: number; name: string }>(rows: R[]): Array<R & { depth: number }> {
  const ids = new Set(rows.map(r => r.id));
  const kids = new Map<string, R[]>();
  for (const r of rows) if (r.parentId && ids.has(r.parentId) && r.parentId !== r.id) kids.set(r.parentId, [...(kids.get(r.parentId) ?? []), r]);
  const byValue = (a: R, b: R) => b.rollupCents - a.rollupCents || a.name.localeCompare(b.name);
  const out: Array<R & { depth: number }> = [];
  const seen = new Set<string>();
  const walk = (r: R, depth: number) => {
    if (seen.has(r.id) || depth > 6) return;
    seen.add(r.id);
    out.push({ ...r, depth });
    for (const c of (kids.get(r.id) ?? []).sort(byValue)) walk(c, depth + 1);
  };
  for (const r of rows.filter(r => !r.parentId || !ids.has(r.parentId)).sort(byValue)) walk(r, 0);
  for (const r of rows) if (!seen.has(r.id)) walk(r, 0);
  return out;
}

export async function AccountsTableTile({ view = "flat" }: { view?: AccountsViewKey }) {
  const ws = await getActiveWorkspace();
  const aiEntitled = hasFeature(ws, "ai");
  const showUsage = usageAnalyticsAllowed(ws);
  const [rawRows, signals, usageByAccount, perms] = await Promise.all([
    loadAccounts(ws.id),
    accountRiskSignals(ws.id),
    showUsage ? accountUsageSignals(ws.id) : Promise.resolve(new Map()),
    getPerms(),
  ]);
  const arrHidden = !can(perms, "arr.view");
  // Without ARR the list goes by name, so its order shows no revenue rank.
  const rows = arrHidden ? maskArrDeep([...rawRows].sort((a, b) => a.name.localeCompare(b.name))) : rawRows;

  // No customers yet: point at the two ways they arrive, not a row of $0 KPIs
  // over a header-only table. (The .inbox-empty styles are the app's empty state.)
  if (rows.length === 0) {
    return (
      <Card>
        <div className="inbox-empty">
          <p className="inbox-empty-head">No customers yet</p>
          <p className="inbox-empty-sub">
            They appear when customers send feedback.
          </p>
          <div className="row gap-5" style={{ flexWrap: "wrap", justifyContent: "center" }}>
            <Link href="/settings/install" className="inbox-empty-link">
              Install the widget <Ic.chevR style={{ width: 11, height: 11 }} />
            </Link>
            <Link href="/settings/account-mapping" className="inbox-empty-link">
              Import a CSV <Ic.chevR style={{ width: 11, height: 11 }} />
            </Link>
          </div>
        </div>
      </Card>
    );
  }

  const riskByAccount = new Map(signals.map(s => [s.accountId, s]));
  // Only show the column if the workspace is entitled AND at least one account
  // has activity — otherwise it's a column of dashes.
  const hasUsage = showUsage && usageByAccount.size > 0;
  const usageClass = hasUsage ? " accounts-row--usage" : "";

  // Roots' rolled-up ARR: a parent that carries its chain's total and the
  // accounts under it count once.
  const totalArr = arrHidden ? maskOne(0) : rows.reduce((n, r) => n + (r.parentId ? 0 : r.rollupCents), 0);
  const hasTree = rows.some(r => r.parentId);
  // Renewal dates come from the CRM. Without any, the column says since when.
  const now = Date.now();
  const hasRenewals = rows.some(r => r.renewalDate);
  const RISK_RANK = { high: 0, medium: 1, low: 2 } as const;
  const riskRank = (id: string) => RISK_RANK[riskByAccount.get(id)?.riskLevel ?? "low"];
  // A date that has passed is no longer the next renewal: it goes last.
  const renewsAt = (d: Date | null) => (d && d.getTime() > now - 86_400_000 ? d.getTime() : Infinity);
  const sorted = view === "renews" ? [...rows].sort((a, b) => (renewsAt(a.renewalDate) === renewsAt(b.renewalDate) ? 0 : renewsAt(a.renewalDate) - renewsAt(b.renewalDate)))
    : view === "risk" && aiEntitled ? [...rows].sort((a, b) => riskRank(a.id) - riskRank(b.id))
    : rows;
  const shown = view === "tree" && hasTree ? treeOrder(rows) : sorted.map(r => ({ ...r, depth: 0 }));
  // A parent and the accounts under it count once (lib/arr-sum).
  const sums = arrSums(rows);
  const arrOf = (pick: (r: (typeof rows)[number]) => boolean) => (arrHidden ? maskOne(0) : sums.arr(rows.filter(pick).map(r => r.id)));
  const renewing = arrOf(r => withinDays(r.renewalDate?.getTime() ?? null, 90, now));
  const atRiskArr = arrOf(r => r.awaitingCount > 0);
  // Sentiment-based at-risk ARR (feature 6) — only meaningful when AI sentiment
  // is populated (Cloud + AI); hidden on self-host where it'd always be $0.
  const highRiskArr = arrHidden ? maskOne(0) : highRiskArrCents(signals);
  const maxArr = rows.reduce((n, r) => Math.max(n, view === "tree" ? r.rollupCents : r.arrCents), 0) || 1;

  return (
    <>
      {/* Portfolio KPI header — revenue at a glance + what's at risk. */}
      <Card>
        <div className="card-body row gap-6" style={{ flexWrap: "wrap", alignItems: "flex-end" }}>
          <Kpi label="Total ARR" value={formatArr(totalArr)} />
          <Kpi label="Customers" value={String(rows.length)} />
          <Kpi label="ARR that needs a reply" value={formatArr(atRiskArr, "", "$0")} />
          {hasRenewals && <Kpi label="ARR renewing in 90 days" value={formatArr(renewing, "", "$0")} />}
          {aiEntitled && <Kpi label={<>ARR at high risk <Info label="What high risk means">Two or more serious problems open, clearly unhappy messages, or a customer who stopped using the product. The reason is beside each name.</Info></>} value={formatArr(highRiskArr, "", "$0")} />}
        </div>
      </Card>

      <Card style={{ padding: 0 }}>
        <div className="list">
          <div className={`list-row head accounts-row${usageClass}`}>
            <span>Customer</span>
            <span>ARR</span>
            <span>{hasRenewals ? "Renews" : "Since"}</span>
            <span>Open</span>
            {hasUsage && <span>Active</span>}
          </div>
          {shown.map(r => {
            const h = health(r.openCount, r.awaitingCount);
            const rolled = view === "tree" && r.rollupCents !== r.arrCents;
            const arrShown = rolled ? r.rollupCents : r.arrCents;
            const risk = riskByAccount.get(r.id);
            const showRisk = aiEntitled && risk && risk.riskLevel !== "low";
            return (
              <Link
                key={r.id}
                href={`/accounts/${r.id}`}
                className={`list-row accounts-row${usageClass}`}
              >
                <div className="acct-name row gap-3 center" style={{ minWidth: 0, paddingLeft: r.depth * 20 }}>
                  <Avatar kind="ink">{firstLetter(r.name)}</Avatar>
                  <div className="col" style={{ minWidth: 0 }}>
                    <span className="row gap-2 center" style={{ minWidth: 0 }}>
                      <span className="fw-med text-md truncate">{r.name}</span>
                      {LEVEL_LABEL[r.level] && <span className="text-2xs muted" style={{ flexShrink: 0 }}>{LEVEL_LABEL[r.level]}</span>}
                      {showRisk && (
                        <span
                          className="text-2xs fw-med"
                          style={{ color: risk!.riskLevel === "high" ? "var(--rust-deep)" : "var(--amber-deep)", flexShrink: 0 }}
                        >
                          {/* The level is in the words, not only the colour. */}
                          <span aria-hidden>↓</span> {riskWord(risk!.riskLevel)}
                        </span>
                      )}
                    </span>
                    <span className="row gap-2 center text-xs muted" style={{ minWidth: 0 }}>
                      <span aria-hidden style={{ width: 7, height: 7, borderRadius: 999, background: h.color, flexShrink: 0 }} title={h.label} />
                      <span className="truncate">{[h.label, ...(showRisk ? riskReasons(risk!) : [`${r.userCount} ${r.userCount === 1 ? "person" : "people"}`])].join(" · ")}</span>
                    </span>
                  </div>
                </div>
                <div className="acct-arr row gap-2 center" style={{ minWidth: 0 }}>
                  {/* No bar without ARR: equal bars would only say "hidden" twice. */}
                  {arrHidden ? <div style={{ flex: 1 }} /> : (
                  <div style={{ flex: 1, height: 6, background: "var(--surface-2)", borderRadius: 999, overflow: "hidden", minWidth: 40 }}>
                    <div style={{ width: `${arrShown > 0 ? Math.max(2, Math.round((Math.min(arrShown, maxArr) / maxArr) * 100)) : 0}%`, height: "100%", background: "var(--brown-65)", borderRadius: 999 }} />
                  </div>)}
                  <span className={arrShown > 0 ? "mono text-sm" : "text-xs muted"} style={{ minWidth: 48, textAlign: "right", flexShrink: 0 }}
                    title={rolled ? "Rolled up: its own ARR or what's under it, whichever is larger" : undefined}>{formatArr(arrShown)}{rolled ? " Σ" : ""}</span>
                </div>
                <span className="acct-since text-xs muted">
                  {!hasRenewals ? (r.since ? formatMonth(r.since) : "—")
                    : !r.renewalDate ? "—"
                    : <>{formatDate(r.renewalDate, { utc: true })}{(() => { const l = soonLabel(r.renewalDate, now); return l && <span className="acct-soon">{l}</span>; })()}</>}
                </span>
                <span className="acct-open text-sm">{r.openCount > 0 ? <Pill ring ringFill>{r.openCount}</Pill> : <span className="muted-2">—</span>}</span>
                {hasUsage && (
                  <span className="acct-active text-xs muted" title="Last product activity">
                    {fmtActive(usageByAccount.get(r.id)?.lastActiveAt ?? null)}
                  </span>
                )}
              </Link>
            );
          })}
        </div>
      </Card>
    </>
  );
}
