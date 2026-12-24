import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, accounts, aiSummaries, initiatives, items, productAreas, type AiSummary, type Workspace } from "@crumb/db";
import { withAiBudget } from "@/lib/ai/run";
import { summarizeRequests, type SummaryInput } from "@/lib/ai/summarize";
import { redactFor, sourceKey } from "@/lib/privacy/policy";

// AI summaries per account, initiative or product area (lib/ai/summarize).
// The newest 60 requests on the target go in, minus any whose source has AI
// turned off, with the workspace's redaction applied. No ARR goes in.

export type SummaryKind = SummaryInput["kind"];
export const SUMMARY_MAX = 60;
const UUID = /^[0-9a-f-]{36}$/i;

export async function getSummary(workspaceId: string, kind: SummaryKind, targetId: string): Promise<AiSummary | null> {
  if (!UUID.test(targetId)) return null;
  const [row] = await db.select().from(aiSummaries)
    .where(and(eq(aiSummaries.workspaceId, workspaceId), eq(aiSummaries.targetType, kind), eq(aiSummaries.targetId, targetId))).limit(1);
  return row ?? null;
}

async function targetName(workspaceId: string, kind: SummaryKind, id: string): Promise<string | null> {
  const t = kind === "account" ? accounts : kind === "initiative" ? initiatives : productAreas;
  const [row] = await db.select({ name: t.name }).from(t).where(and(eq(t.workspaceId, workspaceId), eq(t.id, id))).limit(1);
  return row?.name ?? null;
}

function onTarget(kind: SummaryKind, id: string) {
  if (kind === "account") return eq(items.accountId, id);
  if (kind === "initiative") return eq(items.initiativeId, id);
  return sql`${items.productAreaId} in (
    with recursive tree as (select id from product_areas where id = ${id}
      union all select p.id from product_areas p join tree on p.parent_id = tree.id)
    select id from tree)`;
}

const main = alias(items, "main");

/** The requests a summary reads, newest first, already filtered and redacted.
 *  A customer's own request that was merged into another customer's is still
 *  theirs: it goes in once, in their own words (never the other customer's),
 *  with the status of the one it was merged into. */
export async function summaryRequests(ws: Workspace, kind: SummaryKind, id: string): Promise<SummaryInput["requests"]> {
  const rows = await db
    .select({ shortId: items.shortId, title: items.title, body: items.body, main: main.id, status: main.status, source: items.source, account: accounts.name })
    .from(items)
    .innerJoin(main, eq(main.id, sql`coalesce(${items.mergedIntoId}, ${items.id})`))
    .leftJoin(accounts, eq(accounts.id, items.accountId))
    .where(and(eq(items.workspaceId, ws.id), onTarget(kind, id),
      kind === "account" ? or(isNull(items.mergedIntoId), ne(main.accountId, id)) : isNull(items.mergedIntoId)))
    .orderBy(desc(items.createdAt))
    .limit(SUMMARY_MAX * 2);
  const seen = new Set<string>();
  return rows
    // The plan's AI gate is withAiBudget's; here only the per-source off list.
    .filter(r => !(ws.aiOffSources ?? []).includes(sourceKey(r.source)))
    .filter(r => !seen.has(r.main) && seen.add(r.main))
    .slice(0, SUMMARY_MAX)
    .map(r => ({
      shortId: r.shortId, status: r.status,
      title: redactFor(ws, r.title), body: redactFor(ws, r.body ?? ""),
      account: kind === "account" ? null : r.account,
    }));
}

/** Changes when a request is added, removed or edited. Not on a status change: what was asked is the same. */
export function inputsHash(requests: SummaryInput["requests"]): string {
  const h = createHash("sha256");
  for (const r of requests) h.update(JSON.stringify([r.shortId, r.title, r.body]));
  return h.digest("hex");
}

// A busy account gets a new summary at most this often on its own. The button has no such wait.
const AUTO_EVERY_MS = 60 * 60_000;

/** Whether a summary should be written without anyone asking for it. */
export function summaryDue(row: Pick<AiSummary, "body" | "createdAt"> | null, requests: SummaryInput["requests"], now = Date.now()): boolean {
  if (requests.length === 0) return false;
  if (!row) return true;
  if (row.body.inputs === inputsHash(requests)) return false;
  return !row.body.inputs || now - row.createdAt.getTime() > AUTO_EVERY_MS;
}

export type RefreshResult = { ok: true; summary: AiSummary } | { ok: false; error: string };

/** `auto`: the page asked for it, not a person. */
export async function refreshSummary(ws: Workspace, userId: string, kind: SummaryKind, id: string, auto = false): Promise<RefreshResult> {
  if (!UUID.test(id)) return { ok: false, error: "Not found." };
  const name = await targetName(ws.id, kind, id);
  if (!name) return { ok: false, error: "Not found." };
  const requests = await summaryRequests(ws, kind, id);
  if (requests.length === 0) return { ok: false, error: "No requests to summarize yet." };
  const run = await withAiBudget(ws, () => summarizeRequests({ kind, name, requests }), { background: auto });
  if (!run.ok) return { ok: false, error: run.error === "ai_cap_reached" ? "This month's AI limit is used up." : "AI isn't on for this workspace." };
  if (!run.value || run.value.points.length === 0) return { ok: false, error: "The summary didn't come back. Try again." };
  const values = { workspaceId: ws.id, targetType: kind, targetId: id, body: { ...run.value, inputs: inputsHash(requests) }, itemCount: requests.length, createdByWorkspaceUserId: userId, createdAt: new Date() };
  const [row] = await db.insert(aiSummaries).values(values)
    .onConflictDoUpdate({ target: [aiSummaries.workspaceId, aiSummaries.targetType, aiSummaries.targetId], set: values })
    .returning();
  return { ok: true, summary: row! };
}

// Summaries being written now, and the last failure of each. The model can
// have a queue, so the page starts one and checks back (SummaryLive) instead
// of holding a request open. On globalThis: pages and actions are bundled apart.
type Job = { running: true } | { running: false; error: string; at: number };
const jobs: Map<string, Job> = ((globalThis as { __crumbSummaryJobs?: Map<string, Job> }).__crumbSummaryJobs ??= new Map());
const jobKey = (workspaceId: string, kind: SummaryKind, id: string) => `${workspaceId}:${kind}:${id}`;
// Each try uses one AI call of the month, so after a failure only the button tries again for a while.
const RETRY_MS = 15 * 60_000;

export type SummaryState = { running: boolean; error: string | null };

export function summaryState(workspaceId: string, kind: SummaryKind, id: string): SummaryState {
  const j = jobs.get(jobKey(workspaceId, kind, id));
  if (!j) return { running: false, error: null };
  if (j.running) return { running: true, error: null };
  return { running: false, error: Date.now() - j.at < RETRY_MS ? j.error : null };
}

/** Starts writing a summary, unless that one is being written already. */
export function startSummary(ws: Workspace, userId: string, kind: SummaryKind, id: string, auto = false): void {
  const key = jobKey(ws.id, kind, id);
  if (jobs.get(key)?.running) return;
  jobs.set(key, { running: true });
  void refreshSummary(ws, userId, kind, id, auto)
    .catch((e): RefreshResult => {
      console.error("[summaries] failed", e);
      return { ok: false, error: "The summary didn't come back. Try again." };
    })
    .then(r => {
      if (r.ok) jobs.delete(key);
      else jobs.set(key, { running: false, error: r.error, at: Date.now() });
    });
}
