import "server-only";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import {
  db, items, productAreas, agentProposals, agentRuns, conversations, conversationMessages, dedupeSuggestions,
  type Workspace,
} from "@crumb/db";
import { CLOSED_STATUSES } from "@crumb/ui";
import { log } from "@/lib/log";
import { consumeAiMetric } from "@/lib/usage";
import { runAiScoped } from "@/lib/ai/scope";
import { aiQueueStats } from "@/lib/ai/aistack";
import { AGENT_MODEL, agentAiConfigured, agentAsk } from "@/lib/ai/agent";
import { placeRequests } from "@/lib/ai/product-map";
import { findDuplicateCandidates } from "@/lib/ai/dedup";
import { listPublicRoadmap } from "@/lib/roadmap";
import { aiAllowedFor } from "@/lib/privacy/policy";
import { readAgent, type AgentSettings } from "@/lib/agent/config";
import {
  handoffByWords, handoffPrompt, handoffReason, isYes, mergeReason, parseVote, placeReason, proposalKey,
  guarded, samePrompt, voteConfirmPrompt, votePrompt, voteReason, type HandoffWhy, type ProposalKind,
} from "@/lib/agent/checks";
import type { Guard } from "@/lib/ai/guard";
import { hasFeature } from "@/lib/entitlements";

// The background reviewer's heartbeat for one workspace. The cron
// (app/api/v1/internal/agent) calls runWorkspace for each workspace in turn.
// It looks over what came in, asks the model short questions, and files
// proposals for Needs you. It changes nothing else: a teammate's yes does
// that (lib/agent/decide.ts).
//
// Its model calls go in the queue's background line (lib/ai/aistack.ts), so a
// live chat is always served first. Before each call it checks that queue: if
// live work waits, it stops and the next heartbeat carries on.
//
// Every query below filters by this one workspace's id, and only this
// workspace's text reaches a prompt.

const CLOSED = [...CLOSED_STATUSES];
const PLACE_BATCH = 20;
const MERGE_BATCH = 15;
const CHAT_BATCH = 8;
const MAX_CALLS = 24; // model calls per run, all checks together
const CHAT_QUIET_MIN = 30; // a chat is read once it's been quiet this long
const FIRST_LOOKBACK_DAYS = 14;
const MAX_DEPTH = 8;

type Ws = Workspace;

export type RunResult = {
  workspace: string;
  looked: number;
  proposed: number;
  modelCalls: number;
  stopped: "yield" | "budget" | "cap" | "error" | null;
};

class Stop extends Error {
  constructor(readonly why: "yield" | "budget" | "cap") { super(why); }
}

/** Whether the reviewer runs for this workspace at all. */
export function agentOn(ws: Ws): boolean {
  return agentAiConfigured() && readAgent(ws.agent).on && hasFeature(ws, "ai_agents") && aiAllowedFor(ws, "agent");
}

export async function runWorkspace(ws: Ws, deadline: number): Promise<RunResult> {
  const settings = readAgent(ws.agent);
  const res: RunResult = { workspace: ws.slug, looked: 0, proposed: 0, modelCalls: 0, stopped: null };

  // One run at a time per workspace: an unfinished run from the last 15
  // minutes means another heartbeat still works on it.
  const [busy] = await db.select({ id: agentRuns.id }).from(agentRuns)
    .where(and(eq(agentRuns.workspaceId, ws.id), isNull(agentRuns.finishedAt), gt(agentRuns.startedAt, sql`now() - interval '15 minutes'`)))
    .limit(1);
  if (busy) return res;

  await markStale(ws.id);

  const [lastCursor] = await db.select({ at: agentRuns.mergeCursor }).from(agentRuns)
    .where(and(eq(agentRuns.workspaceId, ws.id), isNotNull(agentRuns.mergeCursor)))
    .orderBy(desc(agentRuns.startedAt)).limit(1);
  const [run] = await db.insert(agentRuns).values({ workspaceId: ws.id }).returning({ id: agentRuns.id });
  let cursor: Date | null = lastCursor?.at ?? null;

  // The model is asked only when there is something new to look at, and a
  // run that asks counts one operation ("agent_ai"). It stops
  // before the shared allowance is gone (aiCapFor).
  let metered = false;
  let noFallback = false;
  // `build` makes the prompt with a fresh guard (lib/ai/guard.ts); the answer
  // is checked against that same guard.
  const ask = async (build: (g: Guard) => string, maxTokens: number, scope: string): Promise<string | null> => {
    if (Date.now() > deadline) throw new Stop("budget");
    if (res.modelCalls >= MAX_CALLS) throw new Stop("budget");
    if (aiQueueStats().waiting > 0) throw new Stop("yield");
    if (!metered) {
      const c = await consumeAiMetric(ws, "agent_ai");
      if (!c.ok) throw new Stop("cap");
      metered = true;
      noFallback = c.noFallback;
    }
    res.modelCalls++;
    const { prompt, g } = guarded(build);
    return runAiScoped({ noFallback, background: true }, () => agentAsk(prompt, g, maxTokens, scope));
  };
  const place = async (reqs: Parameters<typeof placeRequests>[0], areas: Parameters<typeof placeRequests>[1]) => {
    if (Date.now() > deadline || res.modelCalls >= MAX_CALLS) throw new Stop("budget");
    if (aiQueueStats().waiting > 0) throw new Stop("yield");
    if (!metered) {
      const c = await consumeAiMetric(ws, "agent_ai");
      if (!c.ok) throw new Stop("cap");
      metered = true;
      noFallback = c.noFallback;
    }
    res.modelCalls++;
    return runAiScoped({ noFallback, background: true }, () => placeRequests(reqs, areas));
  };

  try {
    if (settings.checks.has("handoff") || settings.checks.has("vote")) await reviewChats(ws, settings, ask, res);
    if (settings.checks.has("place")) await placeOnMap(ws, place, res);
    if (settings.checks.has("merge")) cursor = await findMerges(ws, cursor, ask, res);
  } catch (e) {
    if (e instanceof Stop) res.stopped = e.why;
    else {
      res.stopped = "error";
      log.error("agent run failed", { scope: "crumb/agent", workspace: ws.slug, err: e });
    }
  } finally {
    await db.update(agentRuns).set({
      finishedAt: new Date(), looked: res.looked, proposed: res.proposed, modelCalls: res.modelCalls,
      mergeCursor: cursor, stopped: res.stopped,
    }).where(eq(agentRuns.id, run!.id));
  }
  return res;
}

type Ask = (build: (g: Guard) => string, maxTokens: number, scope: string) => Promise<string | null>;

async function propose(
  wsId: string,
  kind: ProposalKind,
  key: string,
  v: { itemId?: string; targetItemId?: string; areaId?: string; initiativeId?: string; conversationId?: string; detail?: string; reason: string },
  res: RunResult,
): Promise<void> {
  const r = await db.insert(agentProposals)
    .values({ workspaceId: wsId, kind, key, model: AGENT_MODEL, ...v })
    .onConflictDoNothing()
    .returning({ id: agentProposals.id });
  if (r.length) res.proposed++;
}

async function proposed(wsId: string, keys: string[]): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const rows = await db.select({ key: agentProposals.key }).from(agentProposals)
    .where(and(eq(agentProposals.workspaceId, wsId), inArray(agentProposals.key, keys)));
  return new Set(rows.map((r) => r.key));
}

// A pending proposal whose subject moved on (someone placed or merged the
// request by hand, the chat went to a person) leaves Needs you.
async function markStale(wsId: string): Promise<void> {
  await db.execute(sql`
    UPDATE agent_proposals p SET status = 'stale', decided_at = now()
    WHERE p.workspace_id = ${wsId} AND p.status = 'pending' AND (
      (p.kind = 'place' AND EXISTS (SELECT 1 FROM items i WHERE i.id = p.item_id AND (i.product_area_id IS NOT NULL OR i.merged_into_id IS NOT NULL OR i.status IN (${sql.join(CLOSED.map((c) => sql`${c}`), sql`, `)}))))
      OR (p.kind IN ('merge', 'vote') AND EXISTS (SELECT 1 FROM items i WHERE i.id IN (p.item_id, p.target_item_id) AND i.merged_into_id IS NOT NULL))
      OR (p.kind = 'vote' AND EXISTS (SELECT 1 FROM items i WHERE i.id = p.item_id AND i.initiative_id IS NOT NULL))
      OR (p.kind = 'handoff' AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = p.conversation_id AND c.status = 'human'))
    )`);
}

// ─── place requests on the product map ───────────────────────
async function placeOnMap(ws: Ws, place: (r: Parameters<typeof placeRequests>[0], a: Parameters<typeof placeRequests>[1]) => ReturnType<typeof placeRequests>, res: RunResult): Promise<void> {
  const nodes = await db.select({ id: productAreas.id, name: productAreas.name, parentId: productAreas.parentId })
    .from(productAreas).where(eq(productAreas.workspaceId, ws.id));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const pathOf = (n: typeof nodes[number]): string => {
    const parts = [n.name];
    for (let p = byId.get(n.parentId ?? ""), k = 0; p && k < MAX_DEPTH; p = byId.get(p.parentId ?? ""), k++) parts.unshift(p.name);
    return parts.join(" / ");
  };
  const areas = nodes.filter((n) => n.parentId).map((n) => ({ id: n.id, path: pathOf(n) }));
  if (!areas.length) return;

  // Open, unplaced, not yet proposed, a minute old (capture may still be
  // filling it in), from a source the team lets Crumb AI read. One the model
  // found no area for ("none") comes back only once the map has changed: asked
  // every heartbeat, it would keep the model loaded day and night.
  const open = await db.select({ id: items.id, title: items.title, summary: items.aiSummary, source: items.source }).from(items)
    .where(and(
      eq(items.workspaceId, ws.id), isNull(items.productAreaId), isNull(items.mergedIntoId), notInArray(items.status, CLOSED),
      sql`${items.createdAt} < now() - interval '1 minute'`,
      sql`NOT EXISTS (SELECT 1 FROM agent_proposals p WHERE p.workspace_id = ${ws.id} AND p.key = 'place:' || ${items.id}::text
        AND NOT (p.status = 'none' AND EXISTS (SELECT 1 FROM product_areas a WHERE a.workspace_id = ${ws.id} AND a.updated_at > p.created_at)))`,
    ))
    .orderBy(desc(items.createdAt)).limit(PLACE_BATCH);
  const reqs = open.filter((r) => aiAllowedFor(ws, r.source));
  if (!reqs.length) return;
  res.looked += reqs.length;
  const picked = await place(reqs.map(({ id, title, summary }) => ({ id, title, summary })), areas);
  if (!picked) return;
  await db.delete(agentProposals).where(and(
    eq(agentProposals.workspaceId, ws.id), eq(agentProposals.status, "none"), inArray(agentProposals.itemId, reqs.map((r) => r.id)),
  ));
  const unplaced = reqs.filter((r) => !picked.has(r.id));
  if (unplaced.length) {
    await db.insert(agentProposals)
      .values(unplaced.map((r) => ({ workspaceId: ws.id, kind: "place", key: proposalKey("place", r.id), itemId: r.id, reason: "No area fits", status: "none", model: AGENT_MODEL, decidedAt: new Date() })))
      .onConflictDoNothing();
  }
  const pathById = new Map(areas.map((a) => [a.id, a.path]));
  for (const [itemId, areaId] of picked) {
    await propose(ws.id, "place", proposalKey("place", itemId), { itemId, areaId, reason: placeReason(pathById.get(areaId) ?? "an area") }, res);
  }
}

// ─── merge duplicates ────────────────────────────────────────
// Embeddings find close pairs (no model call); the model then confirms each
// pair, because a wrong merge emails a customer.
async function findMerges(ws: Ws, cursor: Date | null, ask: Ask, res: RunResult): Promise<Date | null> {
  const since = cursor ?? new Date(Date.now() - FIRST_LOOKBACK_DAYS * 86_400_000);
  const fresh = await db.select({ id: items.id, title: items.title, body: items.body, source: items.source, createdAt: items.createdAt }).from(items)
    .where(and(
      eq(items.workspaceId, ws.id), isNull(items.mergedIntoId), notInArray(items.status, CLOSED), gt(items.createdAt, since),
      sql`${items.createdAt} < now() - interval '1 minute'`,
    ))
    .orderBy(asc(items.createdAt)).limit(MERGE_BATCH);
  let done = cursor;
  for (const it of fresh) {
    res.looked++;
    if (aiAllowedFor(ws, it.source)) {
      const near = await findDuplicateCandidates({ workspaceId: ws.id, itemId: it.id, limit: 3 });
      const keys = near.map((c) => proposalKey("merge", it.id, c.itemId));
      const seen = await proposed(ws.id, keys);
      const dismissed = await db.select({ a: dedupeSuggestions.itemId, b: dedupeSuggestions.candidateItemId }).from(dedupeSuggestions)
        .where(and(eq(dedupeSuggestions.status, "dismissed"), inArray(dedupeSuggestions.itemId, [it.id, ...near.map((c) => c.itemId)])));
      const said = new Set(dismissed.map((d) => proposalKey("merge", d.a, d.b)));
      for (const c of near) {
        const key = proposalKey("merge", it.id, c.itemId);
        if (seen.has(key) || said.has(key)) continue;
        const [other] = await db.select({ title: items.title, body: items.body, source: items.source, createdAt: items.createdAt }).from(items)
          .where(and(eq(items.id, c.itemId), eq(items.workspaceId, ws.id))).limit(1);
        if (!other || !aiAllowedFor(ws, other.source)) continue;
        if (!isYes(await ask((g) => samePrompt(it, other, g), 6, "merge"))) continue;
        // The newer one folds into the older one, which keeps its history.
        const [src, dst] = other.createdAt > it.createdAt ? [c.itemId, it.id] : [it.id, c.itemId];
        await propose(ws.id, "merge", key, { itemId: src, targetItemId: dst, reason: mergeReason(c.similarity) }, res);
        break; // one merge proposal per request is enough to act on
      }
    }
    done = it.createdAt;
  }
  return done;
}

// ─── review finished Crumb Line chats ────────────────────────
async function reviewChats(ws: Ws, settings: AgentSettings, ask: Ask, res: RunResult): Promise<void> {
  if (!aiAllowedFor(ws, "line")) return;
  const quiet = sql`coalesce(${conversations.lastCustomerAt}, ${conversations.createdAt})`;
  const chats = await db.select({
    id: conversations.id, itemId: conversations.itemId, status: conversations.status,
  }).from(conversations)
    .where(and(
      eq(conversations.workspaceId, ws.id), isNotNull(conversations.itemId),
      sql`${conversations.status} <> 'human'`,
      sql`${quiet} < now() - make_interval(mins => ${CHAT_QUIET_MIN})`,
      sql`(${conversations.reviewedAt} IS NULL OR ${conversations.reviewedAt} < ${quiet})`,
    ))
    .orderBy(asc(quiet)).limit(CHAT_BATCH);
  if (!chats.length) return;
  const roadmap = settings.checks.has("vote")
    ? (await listPublicRoadmap(ws.id, { shippedLimit: 0 })).filter((r) => r.lane !== "shipped").map((r) => ({ id: r.id, name: r.name })).slice(0, 40)
    : [];

  for (const chat of chats) {
    res.looked++;
    const lines = (await db.select({ role: conversationMessages.role, body: conversationMessages.body }).from(conversationMessages)
      .where(eq(conversationMessages.conversationId, chat.id))
      .orderBy(asc(conversationMessages.createdAt)).limit(60))
      .filter((l): l is { role: "customer" | "agent"; body: string } => l.role === "customer" || l.role === "agent");
    const said = lines.filter((l) => l.role === "customer").map((l) => l.body);
    const [item] = await db.select({ id: items.id, title: items.title, body: items.body, initiativeId: items.initiativeId, mergedIntoId: items.mergedIntoId })
      .from(items).where(and(eq(items.id, chat.itemId!), eq(items.workspaceId, ws.id))).limit(1);

    if (settings.checks.has("handoff") && said.length) {
      const key = proposalKey("handoff", chat.id);
      if (!(await proposed(ws.id, [key])).has(key)) {
        let why: HandoffWhy | null = handoffByWords(said);
        if (!why && isYes(await ask((g) => handoffPrompt(lines, g), 6, "handoff"))) why = "unclear";
        if (why) await propose(ws.id, "handoff", key, { conversationId: chat.id, itemId: chat.itemId!, detail: why, reason: handoffReason(why) }, res);
      }
    }

    if (settings.checks.has("vote") && item && !item.initiativeId && !item.mergedIntoId && roadmap.length) {
      const key = proposalKey("vote", item.id);
      if (!(await proposed(ws.id, [key])).has(key)) {
        const entry = parseVote(await ask((g) => votePrompt(item, said.slice(-4), roadmap, g), 20, "vote"), roadmap);
        if (entry && isYes(await ask((g) => voteConfirmPrompt(item, entry, g), 6, "vote-check"))) {
          await propose(ws.id, "vote", key, { itemId: item.id, initiativeId: entry.id, conversationId: chat.id, reason: voteReason(entry.name) }, res);
        }
      }
    }

    await db.update(conversations).set({ reviewedAt: new Date() })
      .where(and(eq(conversations.id, chat.id), eq(conversations.workspaceId, ws.id)));
  }
}
