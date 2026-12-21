import "server-only";
import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { db, fixRuns, items, workspaces, type FixRun, type Workspace, type WorkspaceUser } from "@crumb/db";
import { createIssue, githubApi, issueTicketRef } from "@/lib/integrations/github";
import { fixChat, fixConfigured, FIX_MODEL } from "@/lib/ai/fix";
import { withAiBudget } from "@/lib/ai/run";
import { newGuard } from "@/lib/ai/guard";
import { hasFeature, integrationsAllowed } from "@/lib/entitlements";
import { linkTicket } from "@/lib/item-tickets";
import { log } from "@/lib/log";
import { hasFixWorkflow, loadRepo } from "./repo";
import { FIX_LABEL, issueBody, issueTitle, PERSON_LABEL, prFromComments, READY_LABEL } from "./issue";
import { writeFix } from "./write";

// "Fix with AI": a teammate clicks, Crumb writes a small change and hands it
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
}

export async function latestFix(itemId: string): Promise<FixRun | null> {
  await expire(itemId);
  const [run] = await db.select().from(fixRuns).where(eq(fixRuns.itemId, itemId)).orderBy(desc(fixRuns.createdAt)).limit(1);
  return run ?? null;
}

export async function startFix(ws: Workspace, user: WorkspaceUser, itemShortId: string, origin: string | null): Promise<StartFix> {
  if (user.role !== "admin" && user.role !== "pm") return { ok: false, error: "forbidden" };
  if (!fixAvailable(ws)) return { ok: false, error: "not_entitled" };
  const repo = ws.githubDefaultRepo;
  if (!repo) return { ok: false, error: "no_fix_repo" };
  const [item] = await db.select({ id: items.id, title: items.title, body: items.body, type: items.type })
    .from(items).where(and(eq(items.workspaceId, ws.id), eq(items.shortId, itemShortId))).limit(1);
  if (!item) return { ok: false, error: "not_found" };
  try {
    if (!(await hasFixWorkflow(ws.githubAppInstallId!, repo))) return { ok: false, error: "no_fix_workflow" };
  } catch (err) {
    log.error("fix workflow check failed", { scope: "crumb/fix", err });
    return { ok: false, error: "provider_fetch_failed" };
  }
  await expire(item.id);

  // One metered AI unit for the whole run. The run goes on after the click:
  // it takes a minute or more, and the card shows where it is.
  const budget = await withAiBudget(ws, async () => {
    const [run] = await db.insert(fixRuns)
      .values({ workspaceId: ws.id, itemId: item.id, repo, model: FIX_MODEL, requestedById: user.id })
      .onConflictDoNothing().returning({ id: fixRuns.id });
    if (!run) return false;
    void work(run.id, ws, item, repo, origin ? `${origin}/thread/${itemShortId}` : null);
    return true;
  });
  if (!budget.ok) return { ok: false, error: budget.error };
  return budget.value ? { ok: true } : { ok: false, error: "fix_running" };
}

async function work(runId: string, ws: Workspace, item: { id: string; title: string; body: string; type: string }, repo: string, threadUrl: string | null) {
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
      labels: [FIX_LABEL],
    });
    const key = issueTicketRef(repo, issue.number);
    await set({ status: "testing", issueKey: key, issueUrl: issue.url });
    await linkTicket(ws.id, item.id, { provider: "github", key, uid: issue.nodeId, url: issue.url, status: issue.state });
  } catch (err) {
    log.error("fix run failed", { scope: "crumb/fix", runId, err });
    const big = err instanceof Error && err.message === "repo_too_big";
    await set({ status: "people", why: "failed", detail: big ? "The repository is too big to read." : "GitHub or the AI didn't answer." }).catch(() => {});
  }
}

// The workflow's answer: a label on the fix's issue (GitHub webhook, already
// signature-checked). Scoped to workspaces that hold the sending installation.
export async function fixLabeled(installationId: string, repo: string, issueNumber: number, label: string): Promise<void> {
  if (label !== READY_LABEL && label !== PERSON_LABEL) return;
  const key = issueTicketRef(repo, issueNumber);
  const runs = await db.select({ id: fixRuns.id }).from(fixRuns).where(and(
    eq(fixRuns.issueKey, key), eq(fixRuns.status, "testing"),
    inArray(fixRuns.workspaceId, db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.githubAppInstallId, installationId))),
  ));
  if (runs.length === 0) return;
  let prUrl: string | null = null;
  if (label === READY_LABEL) {
    const r = await githubApi(installationId, `/repos/${repo}/issues/${issueNumber}/comments?per_page=100`);
    if (!r.ok) throw new Error(`github_comments_failed: ${r.status}`);
    prUrl = prFromComments(repo, (await r.json()) as Parameters<typeof prFromComments>[1]);
  }
  await db.update(fixRuns)
    .set(prUrl
      ? { status: "ready", prUrl, updatedAt: new Date() }
      : { status: "people", why: "tests", detail: null, updatedAt: new Date() })
    .where(and(inArray(fixRuns.id, runs.map((x) => x.id)), eq(fixRuns.status, "testing")));
}
