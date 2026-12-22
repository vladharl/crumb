import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db, items, productAreas, queues, routingRules, workspaces } from "@crumb/db";
import { firstMatch, replyDue } from "@/lib/routing";
import { notifyAssigned } from "@/lib/vendor-notify";
import { log } from "@/lib/log";

const MAX_DEPTH = 8;

/** A node and every node above it on the product map. */
export async function areaPath(workspaceId: string, areaId: string | null): Promise<string[]> {
  if (!areaId) return [];
  const nodes = await db.select({ id: productAreas.id, parentId: productAreas.parentId })
    .from(productAreas).where(eq(productAreas.workspaceId, workspaceId));
  const byId = new Map(nodes.map(n => [n.id, n.parentId]));
  const path: string[] = [];
  for (let id: string | null | undefined = areaId, k = 0; id && k < MAX_DEPTH; id = byId.get(id), k++) path.push(id);
  return path;
}

type Rule = typeof routingRules.$inferSelect;

/**
 * Runs the workspace's routing rules on one request. The first match sets its
 * queue (and so its first-reply due date), its type, and its assignee when it
 * has none yet. Runs once per request: a request already in a queue is left
 * alone, so a teammate's later move sticks. Best-effort, never throws.
 * Returns the rule that matched.
 */
export async function routeItem(workspaceId: string, itemId: string): Promise<Rule | null> {
  try {
    const rules = await db.select().from(routingRules)
      .where(eq(routingRules.workspaceId, workspaceId)).orderBy(asc(routingRules.position));
    if (!rules.length) return null;
    const [it] = await db.select().from(items)
      .where(and(eq(items.id, itemId), eq(items.workspaceId, workspaceId), isNull(items.queueId))).limit(1);
    if (!it) return null;
    const rule = firstMatch(rules, {
      title: it.title, body: it.body, type: it.type, source: it.source,
      areaPath: await areaPath(workspaceId, it.productAreaId),
    });
    if (rule) await applyRule(it, rule);
    return rule;
  } catch (err) {
    log.error("routing failed", { scope: "crumb/routing", itemId, err });
    return null;
  }
}

/**
 * Puts a request where a rule says. `placed`: the rule that placed it moments
 * ago, before Crumb had read what kind of request it is. What that rule set
 * may be replaced; what a teammate set since may not.
 */
export async function applyRule(it: typeof items.$inferSelect, rule: Rule, placed?: Rule | null): Promise<void> {
  const patch: Partial<typeof items.$inferInsert> = {};
  if (rule.queueId && rule.queueId !== it.queueId && (!it.queueId || it.queueId === placed?.queueId)) {
    const [[q], [ws]] = await Promise.all([
      db.select().from(queues).where(eq(queues.id, rule.queueId)).limit(1),
      db.select({ hours: workspaces.firstReplyTargetHours }).from(workspaces).where(eq(workspaces.id, it.workspaceId)).limit(1),
    ]);
    if (q) {
      patch.queueId = q.id;
      patch.replyDueAt = replyDue(it.createdAt, q.replyTargetHours ?? ws?.hours ?? null);
      patch.replyReminded = 0;
    }
  }
  if (rule.setType && rule.setType !== it.type) patch.type = rule.setType;
  const assign = rule.assigneeId && rule.assigneeId !== it.assigneeId && (!it.assigneeId || it.assigneeId === placed?.assigneeId) ? rule.assigneeId : null;
  if (assign) patch.assigneeId = assign;
  if (!Object.keys(patch).length) return;
  await db.update(items).set({ ...patch, updatedAt: new Date() }).where(eq(items.id, it.id));
  if (assign) void notifyAssigned({ workspaceId: it.workspaceId, itemId: it.id, assigneeId: assign, actorWorkspaceUserId: null });
}

/** Moves a request to a queue by hand (or out of one), resetting its reply timer. */
export async function setItemQueue(workspaceId: string, itemId: string, queueId: string | null): Promise<boolean> {
  const [it] = await db.select({ id: items.id, createdAt: items.createdAt }).from(items)
    .where(and(eq(items.id, itemId), eq(items.workspaceId, workspaceId))).limit(1);
  if (!it) return false;
  if (!queueId) {
    await db.update(items).set({ queueId: null, replyDueAt: null, replyReminded: 0 }).where(eq(items.id, it.id));
    return true;
  }
  const [q] = await db.select().from(queues).where(and(eq(queues.id, queueId), eq(queues.workspaceId, workspaceId))).limit(1);
  if (!q) return false;
  const [ws] = await db.select({ hours: workspaces.firstReplyTargetHours }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  await db.update(items).set({
    queueId: q.id, replyDueAt: replyDue(it.createdAt, q.replyTargetHours ?? ws?.hours ?? null), replyReminded: 0,
  }).where(eq(items.id, it.id));
  return true;
}
