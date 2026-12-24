import type { SessionUser } from "@/lib/auth";
import { can, may } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";
import "server-only";
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { accountUsers, db, dedupeSuggestions, fixRuns, flowDecisions, items, queues, routingRules, workspaces, workspaceUsers, type FlowDecision, type RoutingRule, type Workspace, type WorkspaceUser } from "@crumb/db";
import { WIDGET_SOURCE } from "@/lib/feedback/source";
import { originFromHeaders } from "@/lib/origin";
import { aiAllowedFor } from "@/lib/privacy/policy";
import { firstMatch, ITEM_TYPES } from "@/lib/routing";
import { applyRule, areaPath } from "@/lib/routing-db";
import { githubApi } from "@/lib/integrations/github";
import { githubAccess, type GithubAccess } from "@/lib/integrations/github-scope";
import { makePass } from "@/lib/fix/pass";
import { MAX_PER_CUSTOMER, readFixAuto, type FixAuto } from "@/lib/fix/auto";
import { fixChat, FIX_MODEL } from "@/lib/ai/fix";
import { newGuard } from "@/lib/ai/guard";
import { withAiBudget } from "@/lib/ai/run";
import { autoFixAvailable, startFix } from "@/lib/fix/run";
import { recordAudit } from "@/lib/audit";
import { log } from "@/lib/log";
import { brake } from "./brake";
import { modelTested } from "./gate";
import { needsPersonByModel } from "./topic";
import { decide, type Decision, type Facts, type Lane } from "./decide";
import { placeNames } from "./place";

// Runs lib/flow/decide.ts on a new request, writes down what it said, and
// starts the fix when that is the answer. Once per request: what a teammate
// changes afterwards stays.

const DAY = 24 * 60 * 60_000;
// A fix on its way, or merged and maybe not live yet.
const LIVE_RUN = sql`(${fixRuns.status} IN ('writing', 'held', 'testing', 'ready', 'shipping', 'shipped') AND ${fixRuns.verdict} IS DISTINCT FROM 'rejected')`;

// One decision at a time per workspace, so a burst of reports can't all see
// "nothing started yet today". The app is one process.
const lines = new Map<string, Promise<unknown>>();
function inLine<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (lines.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = next.catch(() => {}).finally(() => { if (lines.get(key) === tail) lines.delete(key); });
  lines.set(key, tail);
  return next;
}

export type Settled = { lane: Lane; started: boolean } | null;

/**
 * `type`: what Crumb AI read the request as, when it did. `placed`: the rule
 * that already placed it (lib/routing-db). Null: this workspace's rules don't
 * say where requests go. Never throws.
 */
export async function settleItem(workspaceId: string, itemId: string, read: { type?: string | null; placed?: RoutingRule | null } = {}): Promise<Settled> {
  return inLine(workspaceId, () => settle(workspaceId, itemId, read)).catch((err: unknown) => {
    log.error("feedback flow failed", { scope: "crumb/flow", itemId, err });
    return null;
  });
}

async function settle(workspaceId: string, itemId: string, read: { type?: string | null; placed?: RoutingRule | null }): Promise<Settled> {
  const [[ws], rules, [row]] = await Promise.all([
    db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1),
    db.select().from(routingRules).where(eq(routingRules.workspaceId, workspaceId)).orderBy(asc(routingRules.position)),
    db.select({ item: items, email: accountUsers.email }).from(items).leftJoin(accountUsers, eq(accountUsers.id, items.submitterId))
      .where(and(eq(items.id, itemId), eq(items.workspaceId, workspaceId), isNull(items.mergedIntoId))).limit(1),
  ]);
  if (!ws || !row) return null;
  const { item } = row;
  const auto = readFixAuto(ws.fix, ws.githubDefaultRepo);
  if (!rules.some((r) => r.enabled && r.outcome)) return null;

  // Decided already. Only "no rule matched" is worth another look: an area
  // rule can match once the request is on the product map.
  const [before] = await db.select().from(flowDecisions).where(eq(flowDecisions.itemId, itemId)).limit(1);
  if (before && (before.ruleName || before.correctedLane)) return null;

  // A rule that marks the type has the last word; then what Crumb AI read
  // (customers often leave the widget on "Idea"); then what they picked.
  const asRead = read.type ?? item.aiType;
  const readType = !read.placed?.setType && ITEM_TYPES.some((t) => t === asRead) ? asRead! : item.type;
  const routable = { title: item.title, body: item.body, type: readType, source: item.source, areaPath: await areaPath(ws.id, item.productAreaId) };
  const known = await facts(ws, item);
  let d = decide(rules, routable, known);
  // About to be fixed, or it would have been: the model gets a say too, and
  // only to hold it back. The dial on "watch" asks as well, so it shows the truth.
  if (d.lane === "fix" || (d.stopped === "dial" && known.dial === "watch")) {
    const held = await withAiBudget(ws, () => needsPersonByModel(`${item.title}\n${item.body}`, fixChat, newGuard), { n: 0, need: 1 });
    if (!held.ok) d = decide(rules, routable, { ...known, ai: false });
    else if (held.value) d = decide(rules, routable, { ...known, sensitive: true });
  }

  const values = { ruleId: d.ruleId, ruleName: d.ruleName, type: d.type, wanted: d.wanted, lane: d.lane, stopped: d.stopped, checks: d.checks };
  const [saved] = before
    ? (d.ruleName ? await db.update(flowDecisions).set(values).where(and(eq(flowDecisions.id, before.id), isNull(flowDecisions.ruleName), isNull(flowDecisions.correctedLane))).returning() : [])
    : await db.insert(flowDecisions).values({ workspaceId: ws.id, itemId: item.id, ...values }).onConflictDoNothing().returning();
  if (!saved) return null;
  await db.update(items).set({ lane: d.lane }).where(eq(items.id, item.id));

  // The same rule decides the queue and the owner, now that the type is known.
  const rule = rules.find((r) => r.id === d.ruleId);
  if (rule && rule.id !== read.placed?.id) await applyRule(item, rule, read.placed);

  if (d.lane !== "fix") return { lane: d.lane, started: false };
  const started = await begin(ws, item, auto);
  if (started.ok) return { lane: "fix", started: true };
  log.warn("auto fix not started", { scope: "crumb/flow", workspaceId: ws.id, error: started.error });
  await db.update(flowDecisions).set({ lane: "person", stopped: "start" }).where(eq(flowDecisions.id, saved.id));
  await db.update(items).set({ lane: "person" }).where(eq(items.id, item.id));
  return { lane: "person", started: false };
}

// Runs go out in the name of the admin who turned it on, while they're one.
async function begin(ws: Workspace, item: typeof items.$inferSelect, { by, dial }: FixAuto): Promise<{ ok: true } | { ok: false; error: string }> {
  const [user] = by ? await db.select().from(workspaceUsers)
    .where(and(eq(workspaceUsers.id, by), eq(workspaceUsers.workspaceId, ws.id), isNull(workspaceUsers.deactivatedAt))).limit(1) : [];
  // Still someone who may change the rules.
  if (!user) return { ok: false, error: "no_admin" };
  const perms = await permsFor(user);
  if (!can(perms, "rules.manage")) return { ok: false, error: "no_admin" };
  // Every check passed. Only the widget can ship: there the team's own server
  // signed who is writing. Elsewhere a name or an address can be made up.
  if (dial === "ship" && item.source === WIDGET_SOURCE) await makePass(ws.id, item.id, ws.githubDefaultRepo!, user.id);
  return startFix(ws, { ...user, perms } as SessionUser, item.shortId, originFromHeaders(new Headers()), true);
}

async function facts(ws: Workspace, item: typeof items.$inferSelect): Promise<Facts> {
  const auto = readFixAuto(ws.fix, ws.githubDefaultRepo);
  // With no engineer in between, the limit holds for the whole company, not
  // for each person there.
  const recent = and(eq(fixRuns.workspaceId, ws.id), eq(fixRuns.auto, true), gt(fixRuns.createdAt, new Date(Date.now() - DAY)));
  const [[today], [mine], twins] = await Promise.all([
    db.select({ n: count() }).from(fixRuns).where(recent),
    db.select({ n: count() }).from(fixRuns).innerJoin(items, eq(items.id, fixRuns.itemId)).where(and(recent, auto.dial === "ship" ? eq(items.accountId, item.accountId) : eq(items.submitterId, item.submitterId))),
    db.select({ id: fixRuns.id }).from(dedupeSuggestions).innerJoin(fixRuns, eq(fixRuns.itemId, dedupeSuggestions.candidateItemId))
      .where(and(eq(dedupeSuggestions.itemId, item.id), eq(dedupeSuggestions.status, "pending"), eq(fixRuns.workspaceId, ws.id), LIVE_RUN)).limit(1),
  ]);
  return {
    // To the rules, shipping is a fix like any other.
    dial: auto.dial === "ship" ? "draft" : auto.dial, paused: !!auto.paused, test: false,
    repo: !!ws.githubDefaultRepo && !!ws.githubAppInstallId,
    // Nothing starts by itself on a model that didn't pass the AI tests.
    ai: autoFixAvailable(ws) && modelTested(FIX_MODEL) && aiAllowedFor(ws, item.source),
    sensitive: false, // asked last, in settle()
    spoken: (item.context as { voice?: string } | null)?.voice === "recorded",
    same: twins.length > 0,
    today: today?.n ?? 0, perDay: auto.limits.perDay,
    byCustomer: mine?.n ?? 0, perCustomer: MAX_PER_CUSTOMER,
  };
}

// ─── a teammate knows better ─────────────────────────────────

/** Moves a request by hand. The first decision stays on record, corrected. */
export async function setLane(ws: Workspace, user: SessionUser, itemShortId: string, lane: Lane): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!may(user, "requests.edit")) return { ok: false, error: "forbidden" };
  const [it] = await db.select({ id: items.id }).from(items).where(and(eq(items.workspaceId, ws.id), eq(items.shortId, itemShortId))).limit(1);
  if (!it) return { ok: false, error: "not_found" };
  if (lane === "fix") {
    const r = await startFix(ws, user, itemShortId, originFromHeaders(new Headers()));
    if (!r.ok && r.error !== "fix_running") return r;
  }
  await db.update(items).set({ lane }).where(eq(items.id, it.id));
  const [d] = await db.select().from(flowDecisions).where(eq(flowDecisions.itemId, it.id)).limit(1);
  if (d) {
    // Back to where it first went: the decision was right after all.
    const same = d.lane === lane;
    await db.update(flowDecisions).set({ correctedLane: same ? null : lane, correctedById: same ? null : user.id, correctedAt: same ? null : new Date() }).where(eq(flowDecisions.id, d.id));
  }
  return { ok: true };
}

// ─── how fixes end ───────────────────────────────────────────

/** An engineer merged or closed a fix's pull request. */
async function setVerdict(run: { id: string; workspaceId: string; itemId: string }, verdict: "merged" | "rejected", by: string | null, at: Date): Promise<void> {
  const [moved] = await db.update(fixRuns).set({ verdict, decidedBy: by, decidedAt: at })
    .where(and(eq(fixRuns.id, run.id), isNull(fixRuns.verdict))).returning({ id: fixRuns.id });
  if (!moved) return;
  // Turned down: a person has it now.
  if (verdict === "rejected") await db.update(items).set({ lane: "person" }).where(and(eq(items.id, run.itemId), eq(items.lane, "fix")));
  await checkBrake(run.workspaceId);
}

/** A teammate read a fix that waits here (lib/fix/run.ts) and doesn't want it. */
export async function turnDownFix(ws: Workspace, user: SessionUser, itemShortId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!may(user, "requests.edit")) return { ok: false, error: "forbidden" };
  const [run] = await db.update(fixRuns).set({ status: "people", why: "turned_down", detail: null, updatedAt: new Date() })
    .where(and(eq(fixRuns.workspaceId, ws.id), eq(fixRuns.status, "held"), inArray(fixRuns.itemId, db.select({ id: items.id }).from(items).where(and(eq(items.workspaceId, ws.id), eq(items.shortId, itemShortId))))))
    .returning({ id: fixRuns.id, workspaceId: fixRuns.workspaceId, itemId: fixRuns.itemId });
  if (!run) return { ok: false, error: "not_found" };
  await setVerdict(run, "rejected", user.name, new Date());
  return { ok: true };
}

// What GitHub says of a pull request. Null: open, or this app can't see it
// (it holds no permission for pull requests, only for issues).
async function pullState(access: GithubAccess, prUrl: string): Promise<{ merged: boolean; by: string | null; at: Date } | "open" | null> {
  const m = prUrl.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/);
  if (!m) return null;
  const r = await githubApi(access, `/repos/${m[1]}/issues/${m[2]}`);
  if (!r.ok) return null;
  const pr = (await r.json()) as { state?: string; closed_at?: string | null; closed_by?: { login?: string } | null; pull_request?: { merged_at?: string | null } };
  if (!pr.pull_request) return null;
  if (pr.state !== "closed") return "open";
  const at = pr.pull_request.merged_at ?? pr.closed_at;
  return { merged: !!pr.pull_request.merged_at, by: pr.closed_by?.login ?? null, at: at ? new Date(at) : new Date() };
}

/** GitHub closed a fix's issue: merging its pull request does that. `holders` may use its repository. */
export async function fixClosed(holders: Workspace[], issueKey: string, reason: string | null, by: string | null): Promise<void> {
  if (holders.length === 0) return;
  const runs = await db.select({ id: fixRuns.id, workspaceId: fixRuns.workspaceId, itemId: fixRuns.itemId, prUrl: fixRuns.prUrl }).from(fixRuns)
    .where(and(eq(fixRuns.issueKey, issueKey), eq(fixRuns.status, "ready"), isNull(fixRuns.verdict),
      inArray(fixRuns.workspaceId, holders.map((h) => h.id))));
  for (const run of runs) {
    const pr = run.prUrl ? await pullState(githubAccess(holders.find((h) => h.id === run.workspaceId)!)!, run.prUrl) : null;
    if (pr === "open") continue; // someone closed only the issue: syncVerdicts sees the rest
    if (pr) await setVerdict(run, pr.merged ? "merged" : "rejected", pr.by ?? by, pr.at);
    else await setVerdict(run, !reason || reason === "completed" ? "merged" : "rejected", by, new Date());
  }
}

/** Pull requests closed without a merge send no event here, so the cron asks. */
export async function syncVerdicts(limit = 40): Promise<number> {
  const open = await db.select({ id: fixRuns.id, workspaceId: fixRuns.workspaceId, itemId: fixRuns.itemId, prUrl: fixRuns.prUrl, githubAppInstallId: workspaces.githubAppInstallId, githubRepos: workspaces.githubRepos })
    .from(fixRuns).innerJoin(workspaces, eq(workspaces.id, fixRuns.workspaceId))
    .where(and(eq(fixRuns.status, "ready"), isNull(fixRuns.verdict), isNotNull(fixRuns.prUrl), isNotNull(workspaces.githubAppInstallId), gt(fixRuns.createdAt, new Date(Date.now() - 60 * DAY))))
    .orderBy(desc(fixRuns.createdAt)).limit(limit);
  let n = 0;
  for (const run of open) {
    try {
      const pr = await pullState(githubAccess(run)!, run.prUrl!);
      if (!pr || pr === "open") continue;
      await setVerdict(run, pr.merged ? "merged" : "rejected", pr.by, pr.at);
      n++;
    } catch (err) {
      log.warn("fix verdict check failed", { scope: "crumb/flow", runId: run.id, err });
    }
  }
  return n;
}

/** Stops automatic fixes when three of the last five went wrong. */
export async function checkBrake(workspaceId: string): Promise<void> {
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!ws) return;
  const auto = readFixAuto(ws.fix, ws.githubDefaultRepo);
  if (auto.paused || auto.dial === "off") return;
  const runs = await db.select({ status: fixRuns.status, why: fixRuns.why, verdict: fixRuns.verdict }).from(fixRuns)
    .where(and(eq(fixRuns.workspaceId, ws.id), eq(fixRuns.auto, true), eq(fixRuns.repo, ws.githubDefaultRepo!), auto.since ? gt(fixRuns.createdAt, new Date(auto.since)) : undefined))
    .orderBy(desc(fixRuns.createdAt)).limit(50);
  const hit = brake(runs);
  if (!hit) return;
  // Only this key changes, so a setting saved at the same moment survives.
  await db.update(workspaces).set({ fix: sql`jsonb_set(${workspaces.fix}, '{paused}', ${JSON.stringify({ at: new Date().toISOString(), ...hit })}::jsonb)` }).where(eq(workspaces.id, ws.id));
  await recordAudit(ws.id, { action: "fix.paused", actor: { type: "system", label: "Crumb" }, meta: { repo: ws.githubDefaultRepo, ...hit } });
}

// ─── for Settings ────────────────────────────────────────────

export type Tally = { decided: number; right: number; lanes: Record<Lane, number>; drafts: number; merged: number; rejected: number; waiting: number; noChange: number };

/** The last 30 days in numbers. */
export async function flowTally(workspaceId: string): Promise<Tally> {
  const since = new Date(Date.now() - 30 * DAY);
  const [ds, runs] = await Promise.all([
    db.select({ lane: flowDecisions.lane, fixed: flowDecisions.correctedLane, n: count() }).from(flowDecisions)
      .where(and(eq(flowDecisions.workspaceId, workspaceId), gt(flowDecisions.createdAt, since))).groupBy(flowDecisions.lane, flowDecisions.correctedLane),
    db.select({ status: fixRuns.status, verdict: fixRuns.verdict, n: count() }).from(fixRuns)
      .where(and(eq(fixRuns.workspaceId, workspaceId), eq(fixRuns.auto, true), gt(fixRuns.createdAt, since))).groupBy(fixRuns.status, fixRuns.verdict),
  ]);
  const t: Tally = { decided: 0, right: 0, lanes: { fix: 0, product: 0, person: 0 }, drafts: 0, merged: 0, rejected: 0, waiting: 0, noChange: 0 };
  for (const d of ds) {
    t.decided += d.n;
    if (!d.fixed) t.right += d.n;
    t.lanes[d.lane as Lane] += d.n;
  }
  for (const r of runs) {
    t.drafts += r.n;
    if (r.verdict === "merged") t.merged += r.n;
    else if (r.verdict === "rejected") t.rejected += r.n;
    else if (r.status === "people") t.noChange += r.n;
    else t.waiting += r.n;
  }
  return t;
}

/** `place`: the team, lane or teammate it goes to, `who`: the teammate there. Null place: no rule matched. */
export type PreviewRow = { shortId: string; title: string; lane: Lane; rule: string | null; stopped: string | null; place: string | null; who: string | null };
export type Preview = { total: number; places: Array<{ place: string | null; n: number }>; rows: PreviewRow[] };

/** Today's rules on requests that already came in. Starts and changes nothing. */
export async function previewFlow(ws: Workspace): Promise<Preview> {
  const [rules, teams, people, past] = await Promise.all([
    db.select().from(routingRules).where(eq(routingRules.workspaceId, ws.id)).orderBy(asc(routingRules.position)),
    db.select({ id: queues.id, name: queues.name }).from(queues).where(eq(queues.workspaceId, ws.id)),
    db.select({ id: workspaceUsers.id, name: workspaceUsers.name }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, ws.id)),
    db.select().from(items).where(and(eq(items.workspaceId, ws.id), isNull(items.mergedIntoId), gt(items.createdAt, new Date(Date.now() - 90 * DAY))))
      .orderBy(desc(items.createdAt)).limit(200),
  ]);
  const paths = new Map<string, string[]>();
  for (const id of new Set(past.map((i) => i.productAreaId).filter((v): v is string => !!v))) paths.set(id, await areaPath(ws.id, id));
  const n = new Map<string | null, number>();
  const rows: PreviewRow[] = [];
  for (const it of past) {
    const item = { title: it.title, body: it.body, type: it.type, source: it.source, areaPath: it.productAreaId ? paths.get(it.productAreaId)! : [] };
    const placed = firstMatch(rules, item);
    const type = placed?.setType ?? it.aiType ?? it.type;
    // As if auto-fix were on, with the day's limits still open. By the word
    // lists only: the model may hold a few more back.
    const d: Decision = decide(rules, { ...item, type }, {
      dial: "draft", paused: false, test: false, repo: true, ai: aiAllowedFor(ws, it.source), sensitive: false,
      spoken: (it.context as { voice?: string } | null)?.voice === "recorded", same: false, today: 0, perDay: 1, byCustomer: 0, perCustomer: 1,
    });
    const rule = rules.find((r) => r.id === d.ruleId);
    const person = people.find((u) => u.id === rule?.assigneeId)?.name;
    const names = rule ? placeNames({ team: teams.find((t) => t.id === rule.queueId)?.name, lane: d.lane, person }) : [];
    const place = names[0] ?? null;
    n.set(place, (n.get(place) ?? 0) + 1);
    rows.push({ shortId: it.shortId, title: it.title, lane: d.lane, rule: d.ruleName, stopped: d.stopped, place, who: person && person !== place ? person : null });
  }
  // Biggest first, what no rule took last.
  const places = [...n].map(([place, count]) => ({ place, n: count })).sort((a, b) => Number(!a.place) - Number(!b.place) || b.n - a.n);
  return { total: past.length, places, rows };
}

const STARTS_WITHIN = 2 * 60_000;
/**
 * Just sent, and a fix that ships by itself may still start: Crumb AI reads
 * the request first. The customer's open request then waits for its steps.
 */
export async function fixPending(ws: Workspace, item: typeof items.$inferSelect): Promise<boolean> {
  const auto = readFixAuto(ws.fix, ws.githubDefaultRepo);
  if (auto.dial !== "ship" || auto.paused || item.source !== WIDGET_SOURCE || Date.now() - item.createdAt.getTime() > STARTS_WITHIN) return false;
  const [d] = await db.select({ lane: flowDecisions.lane }).from(flowDecisions).where(eq(flowDecisions.itemId, item.id)).limit(1);
  return !d || d.lane === "fix";
}

export async function decisionFor(itemId: string): Promise<(FlowDecision & { movedBy: string | null }) | null> {
  const [r] = await db.select({ d: flowDecisions, movedBy: workspaceUsers.name }).from(flowDecisions)
    .leftJoin(workspaceUsers, eq(workspaceUsers.id, flowDecisions.correctedById)).where(eq(flowDecisions.itemId, itemId)).limit(1);
  return r ? { ...r.d, movedBy: r.movedBy } : null;
}
