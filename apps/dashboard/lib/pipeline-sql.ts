import "server-only";
import { sql } from "drizzle-orm";
import { EMPTY_PIPELINE, type DealKind, type RequestPipeline } from "./pipeline";

// SQL for an item's pipeline and next renewal, as one jsonb column. Raw,
// fully qualified refs to the outer `items` row (see InboxTableTile: drizzle
// renders interpolated columns unqualified inside a subquery). The group is
// the item and the duplicates merged into it; each deal counts once.
export const pipelineJsonSql = sql<unknown>`(
  SELECT jsonb_build_object(
    'open', COALESCE(SUM(d.amount_cents) FILTER (WHERE d.stage_kind = 'open'), 0),
    'won',  COALESCE(SUM(d.amount_cents) FILTER (WHERE d.stage_kind = 'won'), 0),
    'lost', COALESCE(SUM(d.amount_cents) FILTER (WHERE d.stage_kind = 'lost'), 0),
    'kinds', COALESCE(jsonb_agg(DISTINCT d.stage_kind), '[]'::jsonb),
    'nextClose', (EXTRACT(EPOCH FROM MIN(d.close_date) FILTER (WHERE d.stage_kind = 'open' AND d.close_date >= date_trunc('day', now()))) * 1000)::double precision,
    'nextRenewal', (
      SELECT (EXTRACT(EPOCH FROM MIN(a.renewal_date)) * 1000)::double precision
      FROM accounts a
      WHERE a.id IN (SELECT g.account_id FROM items g WHERE g.id = items.id OR g.merged_into_id = items.id)
        AND a.renewal_date >= date_trunc('day', now())
    )
  )
  FROM (
    SELECT DISTINCT o.id, o.amount_cents, o.stage_kind, o.close_date
    FROM items g
    JOIN item_opportunities io ON io.item_id = g.id
    JOIN crm_opportunities o ON o.id = io.opportunity_id
    WHERE g.id = items.id OR g.merged_into_id = items.id
  ) d
)`;

/** The jsonb column as a RequestPipeline. */
export function readPipeline(raw: unknown): RequestPipeline {
  if (!raw || typeof raw !== "object") return EMPTY_PIPELINE;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" ? Number(v) : 0) || 0;
  const ms = (v: unknown) => (v === null || v === undefined ? null : num(v) || null);
  return {
    pipelineOpenArrCents: num(r.open),
    pipelineWonArrCents: num(r.won),
    pipelineLostArrCents: num(r.lost),
    dealKinds: (Array.isArray(r.kinds) ? r.kinds : []).filter((k): k is DealKind => k === "open" || k === "won" || k === "lost"),
    nextCloseMs: ms(r.nextClose),
    nextRenewalMs: ms(r.nextRenewal),
  };
}
