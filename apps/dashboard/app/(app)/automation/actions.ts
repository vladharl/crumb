"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, productAreas, queues, routingRules, workspaceUsers, workspaces, type RoutingMatch } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { ITEM_TYPES, KEYWORD_LIMIT, matchesEverything, RULE_LIMIT } from "@/lib/routing";
import { writeAgent } from "@/lib/agent/config";
import { auditAs } from "@/lib/audit-server";
import { NEVER_LIMIT, readDial, readFixAuto, readLimits, SHIP_PER_DAY } from "@/lib/fix/auto";
import { listRepo, type RepoTree } from "@/lib/fix/repo";
import { githubAccess } from "@/lib/integrations/github-scope";
import { log } from "@/lib/log";
import { fixAvailable, fixProblem } from "@/lib/fix/run";
import { errorMessage } from "@/lib/action-error";
import { hasFeature } from "@/lib/entitlements";
import { readLane } from "@/lib/flow/decide";
import { previewFlow, type Preview } from "@/lib/flow/run";
import { wouldCatch, type Caught } from "@/lib/flow/picture";

export type Result = { ok: true } | { ok: false; error: string };

const TEAM_LIMIT = 30;
const UUID = /^[0-9a-f-]{36}$/i;

async function admin() {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "rules.manage") || isDemo(workspace)) throw new Error("forbidden");
  return workspace;
}

// Rules decide what starts a code change, so each change to them is on record.
async function logRules(workspaceId: string, what: string, name?: string) {
  const { user } = await getActiveSession();
  await auditAs(workspaceId, user, { action: "routing.updated", meta: { what, ...(name ? { rule: name } : {}) } });
}

/**
 * What the rules may start, and the team's limits on it, for the default
 * repository. Admins set it. A PM may only turn it down: stopping must never
 * wait for the right person.
 */
export async function saveFlow(input: { dial: string; lines: number; files: number; perDay: number; never: string[] }): Promise<Result> {
  const { workspace: ws, user } = await getActiveSession();
  if (isDemo(ws) || (!may(user, "requests.edit"))) return { ok: false, error: "Your role can't change this." };
  const repo = ws.githubDefaultRepo;
  if (!repo || !fixAvailable(ws)) return { ok: false, error: "Connect GitHub and choose where new issues go first." };
  const before = readFixAuto(ws.fix, repo);
  const dial = readDial(input.dial);
  const rank = { off: 0, watch: 1, draft: 2, ship: 3 };
  let limits = before.limits;
  if (!may(user, "rules.manage")) {
    if (rank[dial] >= rank[before.dial]) return { ok: false, error: "Your role can't change this." };
    await db.update(workspaces).set({ fix: { ...ws.fix, repo, dial } }).where(eq(workspaces.id, ws.id));
  } else {
    limits = readLimits(input);
    // Never drop a path quietly: the team would think it is protected.
    if (Array.isArray(input.never) && limits.never.length < input.never.length) return { ok: false, error: `That is more than Crumb can keep. Choose at most ${NEVER_LIMIT}, or a whole folder.` };
    if (dial !== "off" && !hasFeature(ws, "auto_fix")) return { ok: false, error: "Auto-fix needs the Growth plan." };
    if ((dial === "draft" || dial === "ship") && before.dial !== dial) {
      const problem = await fixProblem(ws, dial === "ship");
      if (problem) return { ok: false, error: errorMessage(problem) };
    }
    if (dial === "ship" && before.dial !== "ship") limits = { ...limits, perDay: Math.min(limits.perDay, SHIP_PER_DAY) };
    const kept = ws.fix?.repo?.toLowerCase() === repo.toLowerCase() ? ws.fix : {};
    await db.update(workspaces).set({ fix: { ...kept, repo, dial, ...limits, by: user.id } }).where(eq(workspaces.id, ws.id));
  }
  await auditAs(ws.id, user, { action: "fix.updated", meta: { repo, from: before.dial, to: dial, ...limits } });
  done();
  return { ok: true };
}

/** The default repository's folders and files, for "Files it never changes". */
export async function listFixFiles(): Promise<{ ok: true; tree: RepoTree } | { ok: false; error: string }> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't change this." }; }
  const repo = ws.githubDefaultRepo;
  const access = githubAccess(ws);
  if (!repo || !access || !fixAvailable(ws)) return { ok: false, error: "Connect GitHub and choose where new issues go first." };
  try {
    return { ok: true, tree: await listRepo(access, repo, readFixAuto(ws.fix, repo).limits.never) };
  } catch (err) {
    log.error("fix file list failed", { scope: "crumb/fix", err });
    return { ok: false, error: "Couldn't load the files from GitHub. Try again in a few minutes." };
  }
}

/** After the brake (lib/flow/brake.ts): an admin looked, and counting starts again. */
export async function resumeFlow(): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't change this." }; }
  const { user } = await getActiveSession();
  const fix = readFixAuto(ws.fix, ws.githubDefaultRepo);
  if (!fix.paused) return { ok: true };
  await db.update(workspaces).set({ fix: { ...ws.fix, paused: null, since: new Date().toISOString() } }).where(eq(workspaces.id, ws.id));
  await auditAs(ws.id, user, { action: "fix.resumed", meta: { repo: ws.githubDefaultRepo, bad: fix.paused.bad, of: fix.paused.of } });
  done();
  return { ok: true };
}

/** Where past requests would go under the rules as saved. Changes nothing. */
export async function tryRules(): Promise<{ ok: true; preview: Preview } | { ok: false; error: string }> {
  const { workspace, user } = await getActiveSession({ demoReads: true });
  if (!may(user, "requests.edit") && !isDemo(workspace)) return { ok: false, error: "Your role can't try the rules." };
  return { ok: true, preview: await previewFlow(workspace) };
}

const done = () => { revalidatePath("/automation", "layout"); revalidatePath("/inbox"); };

async function memberOk(workspaceId: string, id: string | null): Promise<boolean> {
  if (!id) return true;
  if (!UUID.test(id)) return false;
  const [m] = await db.select({ id: workspaceUsers.id }).from(workspaceUsers)
    .where(and(eq(workspaceUsers.id, id), eq(workspaceUsers.workspaceId, workspaceId))).limit(1);
  return !!m;
}

export async function setDecisionLog(on: boolean): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't change this." }; }
  await db.update(workspaces).set({ workflow: on ? { requireDecision: true } : null }).where(eq(workspaces.id, ws.id));
  done();
  return { ok: true };
}

/** The background reviewer: on or off, and which checks run. Admins. */
export async function setAgent(input: { on: boolean; checks: string[] }): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't change this." }; }
  await db.update(workspaces).set({ agent: writeAgent({ on: !!input.on, checks: (input.checks ?? []).map(String) }) }).where(eq(workspaces.id, ws.id));
  done();
  return { ok: true };
}

export async function saveQueue(input: { id?: string; name: string; hours: number | null; ownerId: string | null }): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't change teams." }; }
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) return { ok: false, error: "Name the team." };
  const hours = input.hours == null || Number.isNaN(input.hours) ? null : Math.round(input.hours);
  if (hours !== null && (hours < 1 || hours > 720)) return { ok: false, error: "Pick a reply target from 1 to 720 hours." };
  if (!(await memberOk(ws.id, input.ownerId))) return { ok: false, error: "Pick a teammate for the reminder." };
  try {
    if (input.id) {
      await db.update(queues).set({ name, replyTargetHours: hours, ownerWorkspaceUserId: input.ownerId })
        .where(and(eq(queues.id, input.id), eq(queues.workspaceId, ws.id)));
    } else {
      const n = await db.$count(queues, eq(queues.workspaceId, ws.id));
      if (n >= TEAM_LIMIT) return { ok: false, error: `A workspace can have ${TEAM_LIMIT} teams.` };
      await db.insert(queues).values({ workspaceId: ws.id, name, replyTargetHours: hours, ownerWorkspaceUserId: input.ownerId });
    }
  } catch {
    return { ok: false, error: "There's already a team with that name." };
  }
  done();
  return { ok: true };
}

export async function deleteQueue(id: string): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't change teams." }; }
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
  outcome: string | null;
  enabled: boolean;
};

function readMatch(m: RoutingMatch | null | undefined): RoutingMatch {
  return {
    areaIds: (m?.areaIds ?? []).filter(id => UUID.test(id)).slice(0, 50),
    keywords: (m?.keywords ?? []).map(k => String(k).trim().slice(0, 60)).filter(Boolean).slice(0, KEYWORD_LIMIT),
    types: (m?.types ?? []).filter(t => (ITEM_TYPES as readonly string[]).includes(t)),
    sources: (m?.sources ?? []).map(s => String(s).slice(0, 16)).slice(0, 20),
  };
}

/** What a rule would have taken of the last requests, before it is saved. Changes nothing. */
export async function tryRule(match: RoutingMatch, id: string | null): Promise<{ ok: true; caught: Caught } | { ok: false; error: string }> {
  const { workspace } = await getActiveSession();
  return { ok: true, caught: await wouldCatch(workspace.id, readMatch(match), id && UUID.test(id) ? id : null) };
}

export async function saveRule(input: RuleInput): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't change rules." }; }
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) return { ok: false, error: "Name the rule." };
  const match = readMatch(input.match);
  if (match.areaIds!.length) {
    const found = await db.select({ id: productAreas.id }).from(productAreas)
      .where(and(eq(productAreas.workspaceId, ws.id), inArray(productAreas.id, match.areaIds!)));
    if (found.length !== match.areaIds!.length) return { ok: false, error: "One of the areas no longer exists." };
  }
  if (input.queueId) {
    const [q] = await db.select({ id: queues.id }).from(queues).where(and(eq(queues.id, input.queueId), eq(queues.workspaceId, ws.id))).limit(1);
    if (!q) return { ok: false, error: "Pick a team." };
  }
  if (!(await memberOk(ws.id, input.assigneeId))) return { ok: false, error: "Pick a teammate." };
  const setType = input.setType && (ITEM_TYPES as readonly string[]).includes(input.setType) ? input.setType : null;
  const outcome = readLane(input.outcome);
  if (!input.queueId && !input.assigneeId && !setType && !outcome) return { ok: false, error: "Pick where the rule sends it." };
  const values = { name, match, queueId: input.queueId, assigneeId: input.assigneeId, setType, outcome, enabled: !!input.enabled };
  if (input.id) {
    await db.update(routingRules).set(values).where(and(eq(routingRules.id, input.id), eq(routingRules.workspaceId, ws.id)));
  } else {
    const existing = await db.select({ id: routingRules.id, position: routingRules.position, match: routingRules.match }).from(routingRules)
      .where(eq(routingRules.workspaceId, ws.id)).orderBy(asc(routingRules.position));
    if (existing.length >= RULE_LIMIT) return { ok: false, error: `A workspace can have ${RULE_LIMIT} rules.` };
    const last = existing.at(-1);
    const next = (last?.position ?? -1) + 1;
    // A rule under one that takes everything would never run, so it goes above it.
    const above = last && matchesEverything(last.match) && !matchesEverything(match);
    await db.transaction(async tx => {
      if (above) await tx.update(routingRules).set({ position: next }).where(eq(routingRules.id, last.id));
      await tx.insert(routingRules).values({ workspaceId: ws.id, position: above ? last.position : next, ...values });
    });
  }
  await logRules(ws.id, input.id ? "changed" : "added", name);
  done();
  return { ok: true };
}

export async function deleteRule(id: string): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't change rules." }; }
  const [gone] = await db.delete(routingRules).where(and(eq(routingRules.id, id), eq(routingRules.workspaceId, ws.id))).returning({ name: routingRules.name });
  if (gone) await logRules(ws.id, "deleted", gone.name);
  done();
  return { ok: true };
}

/** Saves the rule order: ids top to bottom. */
export async function reorderRules(ids: string[]): Promise<Result> {
  let ws; try { ws = await admin(); } catch { return { ok: false, error: "Your role can't change rules." }; }
  await db.transaction(async tx => {
    for (const [i, id] of ids.slice(0, RULE_LIMIT).entries()) {
      await tx.update(routingRules).set({ position: i }).where(and(eq(routingRules.id, id), eq(routingRules.workspaceId, ws.id)));
    }
  });
  await logRules(ws.id, "reordered");
  done();
  return { ok: true };
}
