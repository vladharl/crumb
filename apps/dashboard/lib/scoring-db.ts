import { and, eq, sql } from "drizzle-orm";
import { db, items, accounts, type ScoringConfig } from "@crumb/db";
import { listFields } from "./custom-fields-db";
import { lastTurnSideSql } from "./loop-sql";
import { loopTurn, waitingDays, waitingSince } from "./loop";
import { pipelineJsonSql, readPipeline } from "./pipeline-sql";
import { compileFormula, evaluate, scoreInputs, VARIABLES } from "./scoring";
import { clientScoring, scoreFields } from "./scoring-config";

export type ItemScore = {
  name: string;
  formula: string;
  value: number;
  usesRevenue: boolean;
  /** The inputs the formula reads, in formula order, for the "why" line. */
  inputs: Array<{ name: string; value: number | null }>;
};

/** One request's score under the workspace formula, or null for the revenue default. */
export async function loadItemScore(
  workspace: { id: string; scoring: ScoringConfig | null }, itemId: string, arrHidden: boolean,
): Promise<ItemScore | null> {
  if (!workspace.scoring || workspace.scoring.preset === "revenue") return null;
  const [itemDefs, accountDefs] = await Promise.all([listFields(workspace.id, "item"), listFields(workspace.id, "account")]);
  const fields = scoreFields(itemDefs, accountDefs);
  const scoring = clientScoring(workspace.scoring, fields, arrHidden);
  if (!scoring) return null;
  const compiled = compileFormula(scoring.formula);
  if (!compiled.ok) return null;

  const [row] = await db
    .select({
      status: items.status,
      createdAt: items.createdAt,
      aiSeverity: items.aiSeverity,
      itemFields: items.customValues,
      accountFields: accounts.customValues,
      lastReplySide: lastTurnSideSql(items.id),
      lastExternalReplyMs: sql<number | null>`(
        SELECT (EXTRACT(EPOCH FROM MAX(r.created_at)) * 1000)::double precision
        FROM replies r WHERE r.item_id = items.id AND r.internal = false
      )`,
      arrAtStake: sql<string>`(
        SELECT COALESCE(SUM(a.arr_cents), 0)::bigint
        FROM (SELECT DISTINCT g.account_id FROM items g WHERE g.id = items.id OR g.merged_into_id = items.id) grp
        JOIN accounts a ON a.id = grp.account_id
      )`,
      reachAccounts: sql<number>`(
        SELECT COUNT(DISTINCT g.account_id)::int FROM items g WHERE g.id = items.id OR g.merged_into_id = items.id
      )`,
      pipeline: pipelineJsonSql,
    })
    .from(items)
    .innerJoin(accounts, eq(accounts.id, items.accountId))
    .where(and(eq(items.workspaceId, workspace.id), eq(items.id, itemId)))
    .limit(1);
  if (!row) return null;

  const now = Date.now();
  const createdAtIso = row.createdAt.toISOString();
  const loop = {
    status: row.status,
    lastReplySide: row.lastReplySide,
    createdAtIso,
    lastExternalReplyAtIso: row.lastExternalReplyMs === null ? null : new Date(row.lastExternalReplyMs).toISOString(),
  };
  const wait = loopTurn(loop) === "yours" ? waitingDays(waitingSince(loop), now) : 0;
  const input = scoreInputs({
    arrAtStakeCents: Number(row.arrAtStake),
    reachAccounts: row.reachAccounts,
    aiSeverity: row.aiSeverity,
    createdAtIso,
    pipeline: readPipeline(row.pipeline),
    itemFields: row.itemFields ?? {},
    accountFields: row.accountFields ?? {},
  }, wait, fields, now);

  const order = VARIABLES.map(v => v.name);
  return {
    name: scoring.name,
    formula: scoring.formula,
    value: evaluate(compiled.tree, input),
    usesRevenue: compiled.usesRevenue,
    inputs: [
      ...compiled.variables.sort((a, b) => order.indexOf(a) - order.indexOf(b)).map(n => ({ name: n, value: input.vars[n] ?? null })),
      ...compiled.fields.map(l => ({ name: `[${l}]`, value: input.fields[l] ?? null })),
    ],
  };
}
