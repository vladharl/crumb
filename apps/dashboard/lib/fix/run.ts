import type { SessionUser } from "@/lib/auth";
import { may } from "@/lib/permissions";
import { hasAccess, permsFor } from "@/lib/permissions-db";
import "server-only";
import { and, desc, eq, inArray, isNotNull, isNull, lt, ne } from "drizzle-orm";
import { db, fixRuns, items, workspaceUsers, type FixRun, type Workspace } from "@crumb/db";
import { aiAllowedFor } from "@/lib/privacy/policy";
import { createIssue, githubApi, issueTicketRef } from "@/lib/integrations/github";
import { githubAccess } from "@/lib/integrations/github-scope";
import { fixChat, fixConfigured, FIX_MODEL } from "@/lib/ai/fix";
import { withAiBudget } from "@/lib/ai/run";
import { newGuard } from "@/lib/ai/guard";
import { hasFeature, integrationsAllowed } from "@/lib/entitlements";
import { FIX_ACTIONS, takeAi } from "@/lib/usage";
import { linkTicket } from "@/lib/item-tickets";
import { updateItemStatus } from "@/lib/items/mutations";
import { WIDGET_SOURCE } from "@/lib/feedback/source";
import { log } from "@/lib/log";
import { checkRepo, loadRepo, repoSetup, type RepoSetup } from "./repo";
import { usePass } from "./pass";
import { FIX_LABEL, issueBody, issueTitle, PERSON_LABEL, prFromComments, READY_LABEL, SHIP_LABEL, SHIPPED_LABEL, SHIPPING_LABEL, UNDONE_LABEL } from "./issue";
import { readFixAuto, type FixLimits } from "./auto";
import { writeFix } from "./write";

// "Fix with AI": a teammate clicks (or the team's rules start it: lib/flow),
// Crumb writes a small change and hands it
// to the repository's own workflow in a GitHub issue. Crumb never writes to
// the code: its GitHub app can read files and write issues, nothing more.

export type StartFix = { ok: true } | { ok: false; error: string };

// A run that says "writing" for this long lost its process (a restart).
const WRITING_MS = 20 * 60_000;
const TESTING_MS = 3 * 60 * 60_000;

export const fixAvailable = (ws: Parameters<typeof hasFeature>[0] & Pick<Workspace, "githubAppInstallId">): boolean =>
  fixConfigured() && hasFeature(ws, "ai") && hasFeature(ws, "fix") && integrationsAllowed(ws) && !!ws.githubAppInstallId;

/** The same, started by the team's rules instead of a teammate. */
export const autoFixAvailable = (ws: Parameters<typeof fixAvailable>[0]): boolean => fixAvailable(ws) && hasFeature(ws, "auto_fix");

async function expire(itemId: string) {
  const old = (status: string, ms: number, detail: string) => db.update(fixRuns)
    .set({ status: "people", why: "failed", detail, updatedAt: new Date() })
    .where(and(eq(fixRuns.itemId, itemId), eq(fixRuns.status, status), lt(fixRuns.updatedAt, new Date(Date.now() - ms))));
  await old("writing", WRITING_MS, "The run stopped before it finished.");
  await old("testing", TESTING_MS, "The workflow never answered. Check the Actions tab on GitHub.");
  await old("shipping", TESTING_MS, "The deploy never answered. Check the Actions tab on GitHub.");
}

export async function latestFix(itemId: string): Promise<FixRun | null> {
  await expire(itemId);
  const [run] = await db.select().from(fixRuns).where(eq(fixRuns.itemId, itemId)).orderBy(desc(fixRuns.createdAt)).limit(1);
  return run ?? null;
}

export async function startFix(ws: Workspace, user: SessionUser, itemShortId: string, origin: string | null, auto = false): Promise<StartFix> {
  if (!may(user, "requests.edit")) return { ok: false, error: "forbidden" };
  if (!(auto ? autoFixAvailable(ws) : fixAvailable(ws))) return { ok: false, error: "not_entitled" };
  const repo = ws.githubDefaultRepo;
  if (!repo) return { ok: false, error: "no_fix_repo" };
  const [item] = await db.select({ id: items.id, title: items.title, body: items.body, type: items.type, source: items.source })
    .from(items).where(and(eq(items.workspaceId, ws.id), eq(items.shortId, itemShortId))).limit(1);
  if (!item) return { ok: false, error: "not_found" };
  if (!aiAllowedFor(ws, item.source)) return { ok: false, error: "ai_off_source" };
  await expire(item.id);

  // Only what a rule picked while an admin allows shipping may skip review:
  // lib/flow makes a pass for that one report (./pass). A click never has one.
  const cfg = readFixAuto(ws.fix, repo);
  const asked = auto && cfg.dial === "ship" && item.source === WIDGET_SOURCE && await usePass(ws.id, item.id, repo);
  const ready = await repoReady(ws, repo, asked);
  if (!ready.ok) return ready;
  const { ship } = ready;
  // A second click while one runs is not a second try.
  const [running] = await db.select({ id: fixRuns.id }).from(fixRuns)
    .where(and(eq(fixRuns.itemId, item.id), inArray(fixRuns.status, ["writing", "held", "testing", "shipping"]))).limit(1);
  if (running) return { ok: false, error: "fix_running" };
  // One AI action to try, and the rest of FIX_ACTIONS once there is a tested
  // draft (work), so it starts only with room for both. The run goes on after
  // the click: it takes a minute or more, and the card shows where it is.
  const budget = await withAiBudget(ws, async () => {
    const [run] = await db.insert(fixRuns)
      .values({ workspaceId: ws.id, itemId: item.id, repo, model: FIX_MODEL, requestedById: user.id, auto, ship })
      .onConflictDoNothing().returning({ id: fixRuns.id });
    if (!run) return false;
    void work({ id: run.id, auto, ship, hold: ready.isPublic && !ship, limits: cfg.limits }, ws, item, repo, origin ? `${origin}/thread/${itemShortId}` : null);
    return true;
  }, { metric: "fix_ai", background: auto, need: FIX_ACTIONS });
  if (!budget.ok) return { ok: false, error: budget.error };
  return budget.value ? { ok: true } : { ok: false, error: "fix_running" };
}

// May a fix start in this repository? In the words of an action's error.
async function repoReady(ws: Workspace, repo: string, ship: boolean) {
  try {
    return await checkRepo(githubAccess(ws)!, repo, ship);
  } catch (err) {
    log.error("fix repository check failed", { scope: "crumb/fix", err });
    return { ok: false as const, error: "fix_github" };
  }
}

/** Why automatic fixes can't start in the default repository, or null: asked when an admin turns them on. */
export async function fixProblem(ws: Workspace, ship: boolean): Promise<string | null> {
  const r = await repoReady(ws, ws.githubDefaultRepo!, ship);
  if (!r.ok) return r.error;
  return ship && !r.ship ? "needs_approval" : null;
}

/**
 * Which setup steps the default repository has, for the page where an admin
 * does them. Null: GitHub didn't answer.
 */
export async function fixSetup(ws: Workspace): Promise<RepoSetup | null> {
  const repo = ws.githubDefaultRepo!;
  try {
    const [setup, [opened]] = await Promise.all([
      repoSetup(githubAccess(ws)!, repo),
      db.select({ id: fixRuns.id }).from(fixRuns).where(and(eq(fixRuns.workspaceId, ws.id), eq(fixRuns.repo, repo), isNotNull(fixRuns.prUrl))).limit(1),
    ]);
    return { ...setup, actions: setup.actions || !!opened };
  } catch (err) {
    log.error("fix setup check failed", { scope: "crumb/fix", err });
    return null;
  }
}

const setRun = (runId: string, v: Partial<typeof fixRuns.$inferInsert>) => db.update(fixRuns).set({ ...v, updatedAt: new Date() }).where(eq(fixRuns.id, runId));

async function work({ id: runId, auto, ship, hold, limits }: { id: string; auto: boolean; ship: boolean; hold: boolean; limits: FixLimits }, ws: Workspace, item: { id: string; title: string; body: string; type: string }, repo: string, threadUrl: string | null) {
  const set = (v: Partial<typeof fixRuns.$inferInsert>) => setRun(runId, v);
  try {
    const files = await loadRepo(githubAccess(ws)!, repo);
    const r = await writeFix(item, files, fixChat, newGuard, limits);
    if (r.kind === "people") {
      // A fix without a test that proves it is still worth a person's look.
      await set({ status: "people", why: r.why, detail: r.detail.slice(0, 500), ...(r.patch ? { summary: r.summary, diff: r.patch.diff, changedLines: r.patch.changed } : {}) });
      if (auto) await leaveFix(item.id, r.idea ? "product" : "person");
      return;
    }
    const { patch, summary, test } = r;
    await takeAi(ws, { metric: "fix_ai", background: auto, n: FIX_ACTIONS - 1 });
    // Saved before the issue exists, so its webhook always finds the change.
    // In a public repository the issue shows everyone the weak spot before the
    // fix is live, so a teammate reads it here first (publishFix).
    await set({ summary, diff: patch.diff, testDiff: test.diff, changedLines: patch.changed, ...(hold ? { status: "held" } : {}) });
    if (!hold) await sendToGithub({ id: runId, ship, summary, diff: patch.diff, testDiff: test.diff, changedLines: patch.changed }, ws, item.id, repo, threadUrl);
  } catch (err) {
    log.error("fix run failed", { scope: "crumb/fix", runId, err });
    const big = err instanceof Error && err.message === "repo_too_big";
    await set({ status: "people", why: "failed", detail: big ? "The repository is too big to read." : "GitHub or the AI didn't answer." }).catch(() => {});
    if (auto) await leaveFix(item.id, "person").catch(() => {});
  }
}

type Written = { id: string; ship: boolean; summary: string; diff: string; testDiff: string; changedLines: number };
async function sendToGithub(run: Written, ws: Workspace, itemId: string, repo: string, threadUrl: string | null) {
  const files = [...run.diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1]!);
  const issue = await createIssue(githubAccess(ws)!, repo, {
    title: issueTitle(run.summary),
    body: issueBody({ diff: run.diff, test: run.testDiff, files, changed: run.changedLines, threadUrl }),
    // The one that starts the workflow comes last.
    labels: run.ship ? [SHIP_LABEL, FIX_LABEL] : [FIX_LABEL],
  });
  const key = issueTicketRef(repo, issue.number);
  await setRun(run.id, { status: "testing", issueKey: key, issueUrl: issue.url });
  // A draft an engineer may still turn down is no news for the customer yet.
  if (run.ship) await moveItem(run.id, "progress");
  await linkTicket(ws.id, itemId, { provider: "github", key, uid: issue.nodeId, url: issue.url, status: issue.state });
}

// Nobody approves a fix they started, or one their automation started. A team
// with no second person who may approve would be stuck, so there it's allowed.
async function isOnlyApprover(workspaceId: string, userId: string): Promise<boolean> {
  const others = await db.select({ id: workspaceUsers.id }).from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, workspaceId), ne(workspaceUsers.id, userId), hasAccess()));
  for (const o of others) if (!(await permsFor(o)).deny.has("fixes.approve")) return false;
  return true;
}

/** A teammate read a held fix: it may go to the public repository. */
export async function publishFix(ws: Workspace, user: SessionUser, itemShortId: string, origin: string | null): Promise<StartFix> {
  if (!may(user, "fixes.approve")) return { ok: false, error: "forbidden" };
  if (!fixAvailable(ws)) return { ok: false, error: "not_entitled" };
  const [row] = await db.select({ run: fixRuns, itemId: items.id }).from(fixRuns).innerJoin(items, eq(items.id, fixRuns.itemId))
    .where(and(eq(items.workspaceId, ws.id), eq(items.shortId, itemShortId), eq(fixRuns.status, "held"))).limit(1);
  if (!row?.run.diff || !row.run.testDiff) return { ok: false, error: "not_found" };
  const { run } = row;
  if (run.requestedById === user.id && !(await isOnlyApprover(ws.id, user.id))) return { ok: false, error: "fix_own" };
  // Days can pass before someone reads it.
  const ready = await repoReady(ws, run.repo, false);
  if (!ready.ok) return ready;
  // Two clicks at once open one issue.
  const [mine] = await db.update(fixRuns).set({ status: "testing", updatedAt: new Date() }).where(and(eq(fixRuns.id, run.id), eq(fixRuns.status, "held"))).returning({ id: fixRuns.id });
  if (!mine) return { ok: true };
  try {
    await sendToGithub({ id: run.id, ship: false, summary: run.summary ?? "", diff: run.diff!, testDiff: run.testDiff!, changedLines: run.changedLines ?? 0 }, ws, row.itemId, run.repo, origin ? `${origin}/thread/${itemShortId}` : null);
  } catch (err) {
    log.error("fix publish failed", { scope: "crumb/fix", runId: run.id, err });
    // Only when no issue came of it; else the workflow has it.
    await db.update(fixRuns).set({ status: "held", updatedAt: new Date() }).where(and(eq(fixRuns.id, run.id), isNull(fixRuns.issueKey)));
    return { ok: false, error: "fix_github" };
  }
  return { ok: true };
}

// No fix came of it: the request moves on by itself, unless someone moved it.
async function leaveFix(itemId: string, lane: "product" | "person") {
  await db.update(items).set({ lane }).where(and(eq(items.id, itemId), eq(items.lane, "fix")));
}

// A run nobody has to watch also moves the request itself, so the customer
// and the inbox see where it is. Never a closed request, and back only when a
// fix that was live had to be taken out again.
async function moveItem(runId: string, status: "progress" | "shipped", back = false) {
  const [r] = await db.select({
    workspaceId: fixRuns.workspaceId, shortId: items.shortId, at: items.status, userId: workspaceUsers.id, role: workspaceUsers.role,
  }).from(fixRuns).innerJoin(items, eq(items.id, fixRuns.itemId)).innerJoin(workspaceUsers, eq(workspaceUsers.id, fixRuns.requestedById))
    .where(eq(fixRuns.id, runId)).limit(1);
  if (!r || !([...(back ? ["shipped"] : []), "open", "review", "planned", "progress"].includes(r.at))) return;
  const moved = await updateItemStatus(
    { workspaceId: r.workspaceId, actorWorkspaceUserId: r.userId, role: r.role, perms: await permsFor({ id: r.userId }) },
    { itemShortId: r.shortId, status },
  );
  if (!moved.ok) log.warn("fix status move refused", { scope: "crumb/fix", runId, error: moved.error });
}

// The workflow's answer: a label on the fix's issue (GitHub webhook, already
// signature-checked). `holders` are the workspaces that may use this repository.
// Labels can arrive out of order, so each one only moves a run forward.
const FROM: Record<string, Array<FixRun["status"]>> = {
  [READY_LABEL]: ["testing"],
  [SHIPPING_LABEL]: ["testing", "ready"],
  [SHIPPED_LABEL]: ["testing", "ready", "shipping"],
  // Also after it was live: the workflow keeps watching the app for a while.
  [UNDONE_LABEL]: ["testing", "ready", "shipping", "shipped"],
  [PERSON_LABEL]: ["testing", "ready", "shipping", "shipped"],
};

// Returns the workspaces where a run ended, for the brake (lib/flow).
export async function fixLabeled(holders: Workspace[], repo: string, issueNumber: number, label: string): Promise<string[]> {
  const from = FROM[label];
  if (!from || holders.length === 0) return [];
  const ended: string[] = [];
  const key = issueTicketRef(repo, issueNumber);
  const runs = await db.select({ id: fixRuns.id, workspaceId: fixRuns.workspaceId, itemId: fixRuns.itemId, status: fixRuns.status, ship: fixRuns.ship, prUrl: fixRuns.prUrl }).from(fixRuns).where(and(
    eq(fixRuns.issueKey, key), inArray(fixRuns.status, from),
    inArray(fixRuns.workspaceId, holders.map((h) => h.id)),
  ));
  if (runs.length === 0) return ended;
  let prUrl: string | null = null;
  const failed = label === PERSON_LABEL || label === UNDONE_LABEL;
  if (!failed && runs.some((r) => !r.prUrl)) {
    const r = await githubApi(githubAccess(holders.find((h) => h.id === runs[0]!.workspaceId)!)!, `/repos/${repo}/issues/${issueNumber}/comments?per_page=100`);
    if (!r.ok) throw new Error(`github_comments_failed: ${r.status}`);
    prUrl = prFromComments(repo, (await r.json()) as Parameters<typeof prFromComments>[1]);
  }
  for (const run of runs) {
    const pr = run.prUrl ?? prUrl;
    // Nobody asked for this change to ship: a label can't say it did.
    if ((label === SHIPPING_LABEL || label === SHIPPED_LABEL) && !run.ship) continue;
    // An engineer's own merge is not the workflow's to call back.
    if (failed && run.status === "shipped" && !run.ship) continue;
    const next: Partial<typeof fixRuns.$inferInsert> = failed || !pr
      ? { status: "people", why: label === UNDONE_LABEL ? (run.status === "shipped" ? "undone" : "ship") : pr ? "stuck" : "tests", detail: null, verdict: null, decidedAt: null }
      : { status: label === READY_LABEL ? "ready" : label === SHIPPING_LABEL ? "shipping" : "shipped", prUrl: pr };
    if (next.status === "shipped") Object.assign(next, { verdict: "merged", decidedAt: new Date() });
    const [moved] = await db.update(fixRuns).set({ ...next, updatedAt: new Date() })
      .where(and(eq(fixRuns.id, run.id), eq(fixRuns.status, run.status))).returning({ id: fixRuns.id });
    if (!moved) continue;
    if (next.status === "shipped") await moveItem(run.id, "shipped");
    if (next.status === "people") {
      await leaveFix(run.itemId, "person");
      if (run.status === "shipped") await moveItem(run.id, "progress", true);
    }
    if (next.status === "shipped" || next.status === "people") ended.push(run.workspaceId);
  }
  return ended;
}
