import "server-only";
import { and, count, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import { accountUsers, db, fixRuns, items, workspaces, workspaceUsers, type FixRun, type Workspace, type WorkspaceUser } from "@crumb/db";
import { createIssue, githubApi, issueTicketRef } from "@/lib/integrations/github";
import { fixChat, fixConfigured, FIX_MODEL } from "@/lib/ai/fix";
import { withAiBudget } from "@/lib/ai/run";
import { newGuard } from "@/lib/ai/guard";
import { hasFeature, integrationsAllowed } from "@/lib/entitlements";
import { linkTicket } from "@/lib/item-tickets";
import { updateItemStatus } from "@/lib/items/mutations";
import { aiAllowedFor } from "@/lib/privacy/policy";
import { WIDGET_SOURCE } from "@/lib/feedback/source";
import { log } from "@/lib/log";
import { hasFixWorkflow, loadRepo } from "./repo";
import { FIX_LABEL, issueBody, issueTitle, PERSON_LABEL, prFromComments, READY_LABEL, SHIP_LABEL, SHIPPED_LABEL, SHIPPING_LABEL } from "./issue";
import { isTestCustomer, MAX_AUTO_RUNS, readFixAuto } from "./auto";
import { writeFix } from "./write";

// "Fix with AI": a teammate clicks (or, where an admin turned it on, a
// customer reports a bug: auto.ts), Crumb writes a small change and hands it
// to the repository's own workflow in a GitHub issue. Crumb never writes to
// the code: its GitHub app can read files and write issues, nothing more.

export type StartFix = { ok: true } | { ok: false; error: string };

// A run that says "writing" for this long lost its process (a restart).
const WRITING_MS = 20 * 60_000;
const TESTING_MS = 3 * 60 * 60_000;

export const fixAvailable = (ws: Parameters<typeof hasFeature>[0] & Pick<Workspace, "githubAppInstallId">): boolean =>
  fixConfigured() && hasFeature(ws, "ai") && integrationsAllowed(ws) && !!ws.githubAppInstallId;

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

export async function startFix(ws: Workspace, user: WorkspaceUser, itemShortId: string, origin: string | null, auto = false): Promise<StartFix> {
  if (user.role !== "admin" && user.role !== "pm") return { ok: false, error: "forbidden" };
  if (!fixAvailable(ws)) return { ok: false, error: "not_entitled" };
  const repo = ws.githubDefaultRepo;
  if (!repo) return { ok: false, error: "no_fix_repo" };
  const [item] = await db.select({ id: items.id, title: items.title, body: items.body, type: items.type, source: items.source, submitterId: items.submitterId })
    .from(items).where(and(eq(items.workspaceId, ws.id), eq(items.shortId, itemShortId))).limit(1);
  if (!item) return { ok: false, error: "not_found" };
  try {
    if (!(await hasFixWorkflow(ws.githubAppInstallId!, repo))) return { ok: false, error: "no_fix_workflow" };
  } catch (err) {
    log.error("fix workflow check failed", { scope: "crumb/fix", err });
    return { ok: false, error: "fix_github" };
  }
  await expire(item.id);

  // Only what a teammate wrote as the test customer may skip review.
  let ship = false;
  if (readFixAuto(ws.fix, repo).mode === "ship" && item.source === WIDGET_SOURCE && item.submitterId) {
    const [by] = await db.select({ email: accountUsers.email }).from(accountUsers).where(eq(accountUsers.id, item.submitterId)).limit(1);
    ship = isTestCustomer(by?.email ?? null, ws.slug);
  }
  // One metered AI unit for the whole run. The run goes on after the click:
  // it takes a minute or more, and the card shows where it is.
  const budget = await withAiBudget(ws, async () => {
    const [run] = await db.insert(fixRuns)
      .values({ workspaceId: ws.id, itemId: item.id, repo, model: FIX_MODEL, requestedById: user.id, auto, ship })
      .onConflictDoNothing().returning({ id: fixRuns.id });
    if (!run) return false;
    void work({ id: run.id, auto, ship }, ws, item, repo, origin ? `${origin}/thread/${itemShortId}` : null);
    return true;
  });
  if (!budget.ok) return { ok: false, error: budget.error };
  return budget.value ? { ok: true } : { ok: false, error: "fix_running" };
}

async function work({ id: runId, auto, ship }: { id: string; auto: boolean; ship: boolean }, ws: Workspace, item: { id: string; title: string; body: string; type: string }, repo: string, threadUrl: string | null) {
  const set = (v: Partial<typeof fixRuns.$inferInsert>) => db.update(fixRuns).set({ ...v, updatedAt: new Date() }).where(eq(fixRuns.id, runId));
  try {
    const files = await loadRepo(ws.githubAppInstallId!, repo);
    const r = await writeFix(item, files, fixChat, newGuard);
    if (r.kind === "people") {
      await set({ status: "people", why: r.why, detail: r.detail.slice(0, 500) });
      return;
    }
    const { patch, summary } = r;
    // Saved before the issue exists, so its webhook always finds the change.
    await set({ summary, diff: patch.diff, changedLines: patch.changed });
    const issue = await createIssue(ws.githubAppInstallId!, repo, {
      title: issueTitle(summary),
      body: issueBody({ diff: patch.diff, files: patch.files, changed: patch.changed, threadUrl }),
      // The one that starts the workflow comes last.
      labels: ship ? [SHIP_LABEL, FIX_LABEL] : [FIX_LABEL],
    });
    const key = issueTicketRef(repo, issue.number);
    await set({ status: "testing", issueKey: key, issueUrl: issue.url });
    if (auto || ship) await moveItem(runId, "progress");
    await linkTicket(ws.id, item.id, { provider: "github", key, uid: issue.nodeId, url: issue.url, status: issue.state });
  } catch (err) {
    log.error("fix run failed", { scope: "crumb/fix", runId, err });
    const big = err instanceof Error && err.message === "repo_too_big";
    await set({ status: "people", why: "failed", detail: big ? "The repository is too big to read." : "GitHub or the AI didn't answer." }).catch(() => {});
  }
}

// A run nobody has to watch also moves the request itself, so the customer
// and the inbox see where it is. Only forward, and never a closed request.
async function moveItem(runId: string, status: "progress" | "shipped") {
  const [r] = await db.select({
    workspaceId: fixRuns.workspaceId, shortId: items.shortId, at: items.status, userId: workspaceUsers.id, role: workspaceUsers.role,
  }).from(fixRuns).innerJoin(items, eq(items.id, fixRuns.itemId)).innerJoin(workspaceUsers, eq(workspaceUsers.id, fixRuns.requestedById))
    .where(eq(fixRuns.id, runId)).limit(1);
  if (!r || !(["open", "review", "planned", "progress"].includes(r.at))) return;
  const moved = await updateItemStatus(
    { workspaceId: r.workspaceId, actorWorkspaceUserId: r.userId, role: r.role as "admin" | "pm" | "viewer" },
    { itemShortId: r.shortId, status },
  );
  if (!moved.ok) log.warn("fix status move refused", { scope: "crumb/fix", runId, error: moved.error });
}

// A signed-in customer reported a bug in the widget. Starts a fix when an
// admin turned that on for this kind of customer. True: a run has started.
export async function autoFix(ws: Workspace, customer: { email: string | null }, item: { shortId: string; type: string; source: string | null }, origin: string | null): Promise<boolean> {
  const cfg = readFixAuto(ws.fix, ws.githubDefaultRepo);
  if (cfg.mode === "off" || !cfg.by || item.type !== "bug" || item.source !== WIDGET_SOURCE) return false;
  if (cfg.mode !== "all" && !isTestCustomer(customer.email, ws.slug)) return false;
  if (!fixAvailable(ws) || !aiAllowedFor(ws, item.source)) return false;
  const [user] = await db.select().from(workspaceUsers)
    .where(and(eq(workspaceUsers.id, cfg.by), eq(workspaceUsers.workspaceId, ws.id), isNull(workspaceUsers.deactivatedAt))).limit(1);
  if (user?.role !== "admin") return false;
  const [today] = await db.select({ n: count() }).from(fixRuns)
    .where(and(eq(fixRuns.workspaceId, ws.id), eq(fixRuns.auto, true), gt(fixRuns.createdAt, new Date(Date.now() - 24 * 60 * 60_000))));
  if ((today?.n ?? 0) >= MAX_AUTO_RUNS) {
    log.warn("auto fix cap reached", { scope: "crumb/fix", workspaceId: ws.id });
    return false;
  }
  const r = await startFix(ws, user, item.shortId, origin, true);
  if (!r.ok) log.warn("auto fix not started", { scope: "crumb/fix", workspaceId: ws.id, error: r.error });
  return r.ok;
}

// The workflow's answer: a label on the fix's issue (GitHub webhook, already
// signature-checked). Scoped to workspaces that hold the sending installation.
// Labels can arrive out of order, so each one only moves a run forward.
const FROM: Record<string, Array<FixRun["status"]>> = {
  [READY_LABEL]: ["testing"],
  [SHIPPING_LABEL]: ["testing", "ready"],
  [SHIPPED_LABEL]: ["testing", "ready", "shipping"],
  [PERSON_LABEL]: ["testing", "ready", "shipping"],
};

export async function fixLabeled(installationId: string, repo: string, issueNumber: number, label: string): Promise<void> {
  const from = FROM[label];
  if (!from) return;
  const key = issueTicketRef(repo, issueNumber);
  const runs = await db.select({ id: fixRuns.id, status: fixRuns.status, ship: fixRuns.ship, prUrl: fixRuns.prUrl }).from(fixRuns).where(and(
    eq(fixRuns.issueKey, key), inArray(fixRuns.status, from),
    inArray(fixRuns.workspaceId, db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.githubAppInstallId, installationId))),
  ));
  if (runs.length === 0) return;
  let prUrl: string | null = null;
  if (label !== PERSON_LABEL && runs.some((r) => !r.prUrl)) {
    const r = await githubApi(installationId, `/repos/${repo}/issues/${issueNumber}/comments?per_page=100`);
    if (!r.ok) throw new Error(`github_comments_failed: ${r.status}`);
    prUrl = prFromComments(repo, (await r.json()) as Parameters<typeof prFromComments>[1]);
  }
  for (const run of runs) {
    const pr = run.prUrl ?? prUrl;
    // Nobody asked for this change to ship: a label can't say it did.
    if ((label === SHIPPING_LABEL || label === SHIPPED_LABEL) && !run.ship) continue;
    const next: Partial<typeof fixRuns.$inferInsert> = label === PERSON_LABEL || !pr
      ? { status: "people", why: pr ? "ship" : "tests", detail: null }
      : { status: label === READY_LABEL ? "ready" : label === SHIPPING_LABEL ? "shipping" : "shipped", prUrl: pr };
    const [moved] = await db.update(fixRuns).set({ ...next, updatedAt: new Date() })
      .where(and(eq(fixRuns.id, run.id), inArray(fixRuns.status, from))).returning({ id: fixRuns.id });
    if (moved && next.status === "shipped") await moveItem(run.id, "shipped");
  }
}
