"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray } from "drizzle-orm";
import { db, productAreas, queues, routingRules, workspaceUsers, workspaces, type RoutingMatch } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { ITEM_TYPES, KEYWORD_LIMIT, RULE_LIMIT } from "@/lib/routing";
import { writeAgent } from "@/lib/agent/config";

export type Result = { ok: true } | { ok: false; error: string };

const QUEUE_LIMIT = 30;
const UUID = /^[0-9a-f-]{36}$/i;

async function admin() {
  const { workspace, user } = await getActiveSession();
  if (user.role !== "admin" || isDemo(workspace)) throw new Error("forbidden");
  return workspace;
}

const done = () => { revalidatePath("/settings/workflow"); revalidatePath("/inbox"); };

async function memberOk(workspaceId: string, id: string | null): Promise<boolean> {
  if (!id) return true;
  if (!UUID.test(id)) return false;
  const [m] = await db.select({ id: workspaceUsers.id }).from(workspaceUsers)
    .where(and(eq(workspaceUsers.id, id), eq(workspaceUsers.workspaceId, workspaceId))).limit(1);
  return !!m;
}

export async function setDecisionLog(on: boolean): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Only admins can change this." }; }
  await db.update(workspaces).set({ workflow: on ? { requireDecision: true } : null }).where(eq(workspaces.id, ws.id));
  done();
  return { ok: true };
}

/** The background reviewer: on or off, and which checks run. Admins. */
export async function setAgent(input: { on: boolean; checks: string[] }): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Only admins can change this." }; }
  await db.update(workspaces).set({ agent: writeAgent({ on: !!input.on, checks: (input.checks ?? []).map(String) }) }).where(eq(workspaces.id, ws.id));
  done();
  return { ok: true };
}

export async function saveQueue(input: { id?: string; name: string; hours: number | null; ownerId: string | null }): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Only admins can change queues." }; }
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) return { ok: false, error: "Name the queue." };
  const hours = input.hours == null || Number.isNaN(input.hours) ? null : Math.round(input.hours);
  if (hours !== null && (hours < 1 || hours > 720)) return { ok: false, error: "Pick a reply target from 1 to 720 hours." };
  if (!(await memberOk(ws.id, input.ownerId))) return { ok: false, error: "Pick a teammate as the owner." };
  try {
    if (input.id) {
      await db.update(queues).set({ name, replyTargetHours: hours, ownerWorkspaceUserId: input.ownerId })
        .where(and(eq(queues.id, input.id), eq(queues.workspaceId, ws.id)));
    } else {
      const n = await db.$count(queues, eq(queues.workspaceId, ws.id));
      if (n >= QUEUE_LIMIT) return { ok: false, error: `A workspace can have ${QUEUE_LIMIT} queues.` };
      await db.insert(queues).values({ workspaceId: ws.id, name, replyTargetHours: hours, ownerWorkspaceUserId: input.ownerId });
    }
  } catch {
    return { ok: false, error: "There's already a queue with that name." };
  }
  done();
  return { ok: true };
}

export async function deleteQueue(id: string): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Only admins can change queues." }; }
  await db.delete(queues).where(and(eq(queues.id, id), eq(queues.workspaceId, ws.id)));
  done();
  return { ok: true };
}

export type RuleInput = {
  id?: string;
  name: string;
  match: RoutingMatch;
  queueId: string | null;
  assigneeId: string | null;
  setType: string | null;
  enabled: boolean;
};

export async function saveRule(input: RuleInput): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Only admins can change routing." }; }
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) return { ok: false, error: "Name the rule." };
  const m = input.match ?? {};
  const match: RoutingMatch = {
    areaIds: (m.areaIds ?? []).filter(id => UUID.test(id)).slice(0, 50),
    keywords: (m.keywords ?? []).map(k => String(k).trim().slice(0, 60)).filter(Boolean).slice(0, KEYWORD_LIMIT),
    types: (m.types ?? []).filter(t => (ITEM_TYPES as readonly string[]).includes(t)),
    sources: (m.sources ?? []).map(s => String(s).slice(0, 16)).slice(0, 20),
  };
  if (match.areaIds!.length) {
    const found = await db.select({ id: productAreas.id }).from(productAreas)
      .where(and(eq(productAreas.workspaceId, ws.id), inArray(productAreas.id, match.areaIds!)));
    if (found.length !== match.areaIds!.length) return { ok: false, error: "One of the areas no longer exists." };
  }
  if (input.queueId) {
    const [q] = await db.select({ id: queues.id }).from(queues).where(and(eq(queues.id, input.queueId), eq(queues.workspaceId, ws.id))).limit(1);
    if (!q) return { ok: false, error: "Pick a queue." };
  }
  if (!(await memberOk(ws.id, input.assigneeId))) return { ok: false, error: "Pick a teammate to assign." };
  const setType = input.setType && (ITEM_TYPES as readonly string[]).includes(input.setType) ? input.setType : null;
  if (!input.queueId && !input.assigneeId && !setType) return { ok: false, error: "Pick what the rule does: a queue, an assignee or a type." };
  const values = { name, match, queueId: input.queueId, assigneeId: input.assigneeId, setType, enabled: !!input.enabled };
  if (input.id) {
    await db.update(routingRules).set(values).where(and(eq(routingRules.id, input.id), eq(routingRules.workspaceId, ws.id)));
  } else {
    const existing = await db.select({ position: routingRules.position }).from(routingRules).where(eq(routingRules.workspaceId, ws.id));
    if (existing.length >= RULE_LIMIT) return { ok: false, error: `A workspace can have ${RULE_LIMIT} rules.` };
    const position = existing.reduce((mx, r) => Math.max(mx, r.position), -1) + 1;
    await db.insert(routingRules).values({ workspaceId: ws.id, position, ...values });
  }
  done();
  return { ok: true };
}

export async function deleteRule(id: string): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Only admins can change routing." }; }
  await db.delete(routingRules).where(and(eq(routingRules.id, id), eq(routingRules.workspaceId, ws.id)));
  done();
  return { ok: true };
}

/** Saves the rule order: ids top to bottom. */
export async function reorderRules(ids: string[]): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Only admins can change routing." }; }
  await db.transaction(async tx => {
    for (const [i, id] of ids.slice(0, RULE_LIMIT).entries()) {
      await tx.update(routingRules).set({ position: i }).where(and(eq(routingRules.id, id), eq(routingRules.workspaceId, ws.id)));
    }
  });
  done();
  return { ok: true };
}
