import Link from "next/link";
import { notFound } from "next/navigation";
import { Avatar, Card, PageHead, Pill, STATUS_LABELS } from "@crumb/ui";
import { db, accounts, accountUsers, items } from "@crumb/db";
import { and, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getActiveSession } from "@/lib/server";
import { statusMix } from "@/lib/insights/status-mix";
import { formatDate, formatMonth } from "@/lib/timefmt";
import { AccountArrEdit } from "./AccountArrEdit";
import { getPerms } from "@/lib/permissions-server";
import { can } from "@/lib/permissions";
import { maskOne } from "@/lib/arr-mask";
import { arrSourceLabel } from "@/lib/arr-sources";
import { hasFeature } from "@/lib/entitlements";
import { accountRiskSignals } from "@/lib/insights/churn";
import { riskReasons, riskWord } from "@/lib/insights/risk-words";

const main = alias(items, "main");

async function loadHero(workspaceId: string, accountId: string) {
  const [account] = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, accountId)))
    .limit(1);
  if (!account) return null;

  const [statsRows, [{ count: requesterCount }]] = await Promise.all([
    db
      .select({ status: main.status, count: sql<number>`COUNT(DISTINCT ${main.id})::int` })
      .from(items)
      // A request merged into another one counts as that one, once.
      .innerJoin(main, eq(main.id, sql`COALESCE(${items.mergedIntoId}, ${items.id})`))
      .where(eq(items.accountId, accountId))
      .groupBy(main.status),
    db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(accountUsers)
      // Someone imported from a CRM who never wrote doesn't count.
      .where(and(eq(accountUsers.accountId, accountId), sql`(EXISTS (SELECT 1 FROM items w WHERE w.submitter_id = account_users.id)
        OR EXISTS (SELECT 1 FROM replies w WHERE w.account_user_id = account_users.id))`)),
  ]);

  return { account, stats: statusMix(statsRows), requesterCount };
}

export async function AccountHeroTile({ accountId }: { accountId: string }) {
  const { workspace: ws, user } = await getActiveSession();
  const data = await loadHero(ws.id, accountId);
  if (!data) notFound();
  const { account, stats, requesterCount } = data;
  const risk = hasFeature(ws, "ai") ? (await accountRiskSignals(ws.id, accountId))[0] ?? null : null;
  const arrHidden = !can(await getPerms(), "arr.view");
  const canEdit = (user.role === "admin" || user.role === "pm") && !arrHidden;
  const sinceLabel = account.since ? formatMonth(account.since) : "—";
  // "from Stripe" and the like; nothing for typed-in ARR or none yet.
  const arrFrom = !arrHidden && account.arrCents > 0 ? arrSourceLabel(account.arrSource, account.externalCrmProvider) : null;

  return (
    <>
      <PageHead
        crumb={<Link href="/accounts" style={{ color: "inherit" }}>Customers</Link>}
        title={account.name}
      />

      <Card>
        <div className="card-body row gap-5" style={{ alignItems: "center", flexWrap: "wrap" }}>
          <Avatar kind="ink" size="xl">{account.name[0]}</Avatar>
          <div className="col gap-2 grow" style={{ minWidth: "fit-content" }}>
            <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
              <span className="serif" style={{ fontSize: 32, lineHeight: 1.1 }}>{account.name}</span>
              <AccountArrEdit accountId={account.id} arrCents={arrHidden ? maskOne(account.arrCents) : account.arrCents} canEdit={canEdit} />
              {arrFrom && <span className="text-xs muted">{arrFrom}</span>}
              {account.since && <Pill>since {sinceLabel}</Pill>}
              {account.renewalDate && <Pill>renews {formatDate(account.renewalDate, { utc: true })}</Pill>}
            </div>
            <div className="text-sm muted">
              {requesterCount === 0 ? "Nobody has written in yet." : `${requesterCount} ${requesterCount === 1 ? "person" : "people"} wrote in.`}{risk && risk.riskLevel !== "low" && <> <span style={{ color: risk.riskLevel === "high" ? "var(--rust-deep)" : "var(--amber-deep)" }}>{riskWord(risk.riskLevel)}: {riskReasons(risk).join(", ")}</span></>}
            </div>
          </div>
          <div className="row gap-6 hero-stats" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
            {[
              // statusMix buckets: the first two hold two statuses each.
              [String(stats.open),     "Open / In review"],
              [String(stats.progress), "Planned / In progress"],
              [String(stats.shipped),  STATUS_LABELS.shipped],
              [String(stats.declined), STATUS_LABELS.declined],
              [String(stats.deferred), STATUS_LABELS.deferred],
              // Closed by the customer: only when there are some, so the numbers add up to Requests below.
              ...(stats.otherClosed > 0 ? [[String(stats.otherClosed), STATUS_LABELS.resolved] as const] : []),
            ].map(([n, l]) => (
              <div key={l} className="kpi" style={{ alignItems: "center" }}>
                <span className="num">{n}</span>
                <span className="lbl">{l}</span>
              </div>
            ))}
          </div>
        </div>
      </Card>
    </>
  );
}
