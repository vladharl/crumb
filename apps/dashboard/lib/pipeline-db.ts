import "server-only";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { db, accounts, crmOpportunities, itemOpportunities, items } from "@crumb/db";
import type { DealKind } from "./pipeline";

/** Whether the workspace has any CRM deal or renewal date: the pipeline UI shows only then. */
export async function workspaceHasPipeline(workspaceId: string): Promise<boolean> {
  const rows = (await db.execute(sql`
    SELECT EXISTS (SELECT 1 FROM crm_opportunities WHERE workspace_id = ${workspaceId})
        OR EXISTS (SELECT 1 FROM accounts WHERE workspace_id = ${workspaceId} AND renewal_date IS NOT NULL) AS on
  `)) as unknown as Array<{ on: boolean }>;
  return !!rows[0]?.on;
}

export type DealView = {
  id: string;
  name: string;
  accountName: string | null;
  stage: string | null;
  kind: DealKind;
  amountCents: number;
  closeDate: string | null; // YYYY-MM-DD
  isRenewal: boolean;
  url: string | null;
  // How it was linked: by a teammate, or by the Salesforce app.
  source: string;
};

export type ThreadPipeline = {
  linked: DealView[];
  /** Deals of the accounts asking (and their parent and child accounts) not linked yet. */
  candidates: DealView[];
  pipelineOpenArrCents: number;
  pipelineWonArrCents: number;
  pipelineLostArrCents: number;
  renewals: Array<{ accountName: string; renewalMs: number; arrCents: number }>;
};

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** The thread's Pipeline card, or null when the workspace has no deals or renewals. */
export async function loadThreadPipeline(workspaceId: string, itemId: string): Promise<ThreadPipeline | null> {
  if (!(await workspaceHasPipeline(workspaceId))) return null;

  const group = await db
    .select({ id: items.id, accountId: items.accountId })
    .from(items)
    .where(and(eq(items.workspaceId, workspaceId), or(eq(items.id, itemId), eq(items.mergedIntoId, itemId))));
  const itemIds = group.map(g => g.id);
  const accountIds = [...new Set(group.map(g => g.accountId))];

  const deal = {
    id: crmOpportunities.id,
    name: crmOpportunities.name,
    accountName: accounts.name,
    stage: crmOpportunities.stage,
    kind: crmOpportunities.stageKind,
    amountCents: crmOpportunities.amountCents,
    closeDate: crmOpportunities.closeDate,
    isRenewal: crmOpportunities.isRenewal,
    url: crmOpportunities.url,
  };
  const toView = (r: { id: string; name: string; accountName: string | null; stage: string | null; kind: string; amountCents: number; closeDate: Date | null; isRenewal: boolean; url: string | null }, source = "manual"): DealView => ({
    ...r, kind: r.kind as DealKind, amountCents: Number(r.amountCents), closeDate: day(r.closeDate), source,
  });

  const linkedRows = await db
    .selectDistinctOn([crmOpportunities.id], { ...deal, source: itemOpportunities.source })
    .from(itemOpportunities)
    .innerJoin(crmOpportunities, eq(crmOpportunities.id, itemOpportunities.opportunityId))
    .leftJoin(accounts, eq(accounts.id, crmOpportunities.accountId))
    .where(inArray(itemOpportunities.itemId, itemIds))
    .orderBy(crmOpportunities.id);
  const linked = linkedRows.map(r => toView(r, r.source))
    .sort((a, b) => order(a.kind) - order(b.kind) || (a.closeDate ?? "").localeCompare(b.closeDate ?? ""));
  const linkedIds = new Set(linked.map(d => d.id));

  // The accounts asking, plus their parents and children: a deal is often
  // on the parent account while the request came from a subsidiary.
  const family = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(
      eq(accounts.workspaceId, workspaceId),
      or(
        inArray(accounts.id, accountIds),
        inArray(accounts.parentAccountId, accountIds),
        sql`${accounts.id} IN (SELECT parent_account_id FROM accounts WHERE id IN ${accountIds})`,
      ),
    ));
  const candidateRows = await db
    .select(deal)
    .from(crmOpportunities)
    .leftJoin(accounts, eq(accounts.id, crmOpportunities.accountId))
    .where(and(eq(crmOpportunities.workspaceId, workspaceId), inArray(crmOpportunities.accountId, family.map(f => f.id))))
    .orderBy(asc(crmOpportunities.stageKind), asc(crmOpportunities.closeDate));
  const candidates = candidateRows.map(r => toView(r)).filter(d => !linkedIds.has(d.id));

  const renewalRows = await db
    .select({
      id: accounts.id, accountName: accounts.name, renewalDate: accounts.renewalDate,
      arrCents: sql<string>`crumb_account_rollup(accounts.id)`,
      above: sql<string[] | null>`(WITH RECURSIVE up AS (
        SELECT p.parent_account_id AS id, 1 AS depth FROM accounts p WHERE p.id = accounts.id
        UNION ALL SELECT p.parent_account_id, up.depth + 1 FROM accounts p JOIN up ON p.id = up.id WHERE up.depth < 5
      ) SELECT jsonb_agg(up.id) FROM up WHERE up.id IS NOT NULL)`,
    })
    .from(accounts)
    .where(and(inArray(accounts.id, accountIds), sql`${accounts.renewalDate} >= date_trunc('day', now())`))
    .orderBy(asc(accounts.renewalDate));

  const sum = (k: DealKind) => linked.filter(d => d.kind === k).reduce((n, d) => n + d.amountCents, 0);
  return {
    linked,
    candidates,
    pipelineOpenArrCents: sum("open"),
    pipelineWonArrCents: sum("won"),
    pipelineLostArrCents: sum("lost"),
    renewals: renewalRows.map(r => ({ id: r.id, above: r.above ?? [], accountName: r.accountName, renewalMs: r.renewalDate!.getTime(), arrCents: Number(r.arrCents) })),
  };
}

const order = (k: DealKind) => (k === "open" ? 0 : k === "won" ? 1 : 2);
