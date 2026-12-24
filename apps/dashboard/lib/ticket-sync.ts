import "server-only";
import { arrSums } from "@/lib/arr-sum";
import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { db, accounts, items, itemTickets, workspaces, type Workspace } from "@crumb/db";
import * as Linear from "./integrations/linear";
import * as Jira from "./integrations/jira";
import { clearProviderInstall, IntegrationAuthError } from "./integrations/revoke";
import { resolveSyncConfig } from "./ticket-sync-config";
import { evidenceText, type Evidence } from "./ticket-evidence";
import { originFromHeaders } from "./origin";
import { log } from "./log";
import { writeBackStatus } from "./integrations/github-ingest";
import { TRACKERS, isTracker, pushCaseStatus, pushTrackerStatus, upsertTrackerEvidence } from "./tracker-sync";
import { CSM_PROJECT } from "./integrations/servicenow-link";

// Crumb → tracker: move linked Linear and Jira tickets when a request's status
// changes, and keep the evidence comment on each ticket current. Status push is
// opt-in, evidence is on unless turned off (Settings, Connections, Two-way sync), and both are
// fire-and-forget: a tracker that is down never fails the Crumb write.
// GitHub issues have no workflow to map: they get a status label and comment
// instead, when community ingest write-back is on (writeBackGithub).

type Ws = Pick<Workspace,
  | "id" | "ticketSync" | "linearAccessToken" | "linearRefreshToken" | "linearTokenExpiresAt"
  | "jiraAccessToken" | "jiraRefreshToken" | "jiraTokenExpiresAt" | "jiraSiteUrl" | "trackers">;

async function loadWs(workspaceId: string): Promise<Ws | null> {
  const [ws] = await db.select({
    id: workspaces.id, ticketSync: workspaces.ticketSync,
    linearAccessToken: workspaces.linearAccessToken, linearRefreshToken: workspaces.linearRefreshToken,
    linearTokenExpiresAt: workspaces.linearTokenExpiresAt,
    jiraAccessToken: workspaces.jiraAccessToken, jiraRefreshToken: workspaces.jiraRefreshToken,
    jiraTokenExpiresAt: workspaces.jiraTokenExpiresAt, jiraSiteUrl: workspaces.jiraSiteUrl,
    trackers: workspaces.trackers,
  }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  return ws ?? null;
}

async function onError(ws: Ws, err: unknown, what: string): Promise<void> {
  if (err instanceof IntegrationAuthError) {
    await clearProviderInstall(ws.id, err.provider);
    return;
  }
  log.warn(`ticket sync: ${what} failed`, { scope: "crumb/ticket-sync", workspaceId: ws.id, err });
}

// The Jira project a key belongs to: PROJ-7 → PROJ.
const jiraProject = (key: string) => key.replace(/-\d+$/, "");

// ─── status push ─────────────────────────────────────────────

export async function pushTicketStatus(workspaceId: string, itemId: string, status: string): Promise<void> {
  const ws = await loadWs(workspaceId);
  if (!ws) return;
  await writeBackGithub(workspaceId, itemId, status);
  if (ws.trackers) await pushCaseStatus(ws.id, ws.trackers, itemId, status);
  const cfg = resolveSyncConfig(ws.ticketSync);
  if (!cfg.pushStatus) return;
  if (ws.trackers) await pushTrackerStatus(ws.id, ws.trackers, itemId, status);
  const tickets = await db.select().from(itemTickets).where(eq(itemTickets.itemId, itemId));
  for (const t of tickets) {
    try {
      if (t.provider === "linear" && ws.linearAccessToken) {
        const token = await Linear.liveToken(ws);
        if (!token) continue;
        const issue = await Linear.fetchIssueDetail(token, t.ticketUid ?? t.ticketKey);
        const stateId = issue?.teamId ? cfg.linear[issue.teamId]?.[status] : undefined;
        if (issue && stateId) await Linear.moveIssue(token, issue.id, stateId);
      } else if (t.provider === "jira" && ws.jiraAccessToken) {
        const target = cfg.jira[t.project ?? jiraProject(t.ticketKey)]?.[status];
        if (target && t.status?.toLowerCase() !== target.toLowerCase()) {
          const moved = await Jira.transitionTo(ws, t.ticketKey, target);
          if (!moved) log.info("ticket sync: no Jira transition leads there", { scope: "crumb/ticket-sync", key: t.ticketKey, target });
        }
      }
    } catch (err) {
      await onError(ws, err, `push ${t.provider} ${t.ticketKey}`);
    }
  }
}

// GitHub issues and discussions a request came from (community ingest) get a
// status label and comment, when the workspace turned write-back on.
async function writeBackGithub(workspaceId: string, itemId: string, status: string): Promise<void> {
  const [ws] = await db.select({
    id: workspaces.id, name: workspaces.name, githubAppInstallId: workspaces.githubAppInstallId, githubRepos: workspaces.githubRepos, githubIngest: workspaces.githubIngest,
  }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!ws?.githubAppInstallId || !ws.githubIngest?.writeBack) return;
  const tickets = await db.select().from(itemTickets).where(and(eq(itemTickets.itemId, itemId), eq(itemTickets.provider, "github")));
  for (const t of tickets) {
    try {
      await writeBackStatus(ws, t, status);
    } catch (err) {
      log.warn("ticket sync: github write-back failed", { scope: "crumb/ticket-sync", workspaceId, key: t.ticketKey, err: String(err) });
    }
  }
}

// ─── evidence comment ────────────────────────────────────────

// Every request linked to the same ticket, with the requests merged into them.
async function evidenceFor(workspaceId: string, provider: string, ticketUid: string | null, ticketKey: string): Promise<Evidence> {
  const sameTicket = ticketUid ? eq(itemTickets.ticketUid, ticketUid) : eq(itemTickets.ticketKey, ticketKey);
  const linked = await db.select({ itemId: itemTickets.itemId }).from(itemTickets)
    .where(and(eq(itemTickets.workspaceId, workspaceId), eq(itemTickets.provider, provider), sameTicket));
  const heads = linked.map(l => l.itemId);
  if (heads.length === 0) return { requests: 0, customers: 0, arrCents: 0, accounts: [], quotes: [], links: [] };
  const group = await db.select({
    id: items.id, shortId: items.shortId, body: items.body, title: items.title, accountId: items.accountId,
    accountName: accounts.name, arrCents: accounts.arrCents, isHead: sql<boolean>`${inArray(items.id, heads)}`,
  }).from(items)
    .innerJoin(accounts, eq(accounts.id, items.accountId))
    .where(and(eq(items.workspaceId, workspaceId), or(inArray(items.id, heads), inArray(items.mergedIntoId, heads))));
  const byAccount = new Map<string, { name: string; arrCents: number }>();
  for (const r of group) byAccount.set(r.accountId, { name: r.accountName, arrCents: Number(r.arrCents ?? 0) });
  const { arr, count } = arrSums(await db.select({ id: accounts.id, arrCents: accounts.arrCents, level: accounts.level, parentId: accounts.parentAccountId })
    .from(accounts).where(eq(accounts.workspaceId, workspaceId)));
  const origin = originFromHeaders(new Headers());
  // Quotes from the biggest accounts first, one per account.
  const seen = new Set<string>();
  const quotes = [...group]
    .sort((a, b) => Number(b.arrCents ?? 0) - Number(a.arrCents ?? 0))
    .filter(r => (r.body || r.title).trim() && !seen.has(r.accountId) && seen.add(r.accountId))
    .map(r => ({ text: r.body || r.title, account: r.accountName }));
  return {
    requests: group.length,
    customers: count(byAccount.keys()),
    arrCents: arr(byAccount.keys()),
    accounts: [...byAccount.values()],
    quotes,
    links: group.filter(r => r.isHead).map(r => ({ shortId: r.shortId, url: origin ? `${origin}/thread/${r.shortId}` : null })),
  };
}

// Post or update the evidence comment on the tickets linked to `itemIds`.
// Unchanged text (same hash) never calls the tracker.
export async function refreshEvidence(workspaceId: string, itemIds: string[]): Promise<number> {
  if (itemIds.length === 0) return 0;
  const ws = await loadWs(workspaceId);
  if (!ws) return 0;
  const cfg = resolveSyncConfig(ws.ticketSync);
  if (!cfg.evidence.enabled || cfg.evidence.fields.length === 0) return 0;
  const rows = await db.select().from(itemTickets)
    .where(and(eq(itemTickets.workspaceId, workspaceId), inArray(itemTickets.itemId, itemIds), inArray(itemTickets.provider, ["linear", "jira", ...TRACKERS])));
  // One comment per ticket, however many requests link to it.
  const tickets = new Map<string, typeof rows>();
  for (const r of rows) {
    // No counts or ARR on a customer's own ServiceNow case.
    if (r.provider === "servicenow" && r.project === CSM_PROJECT) continue;
    const k = `${r.provider}:${r.ticketUid ?? r.ticketKey}`;
    tickets.set(k, [...(tickets.get(k) ?? []), r]);
  }
  let posted = 0;
  for (const group of tickets.values()) {
    const t = group[0]!;
    try {
      const text = evidenceText(await evidenceFor(workspaceId, t.provider, t.ticketUid, t.ticketKey), cfg.evidence.fields);
      const hash = createHash("sha256").update(text).digest("hex");
      const commentId = group.find(g => g.evidenceCommentId)?.evidenceCommentId ?? null;
      if (commentId && group.every(g => g.evidenceHash === hash)) continue;
      let id: string;
      if (isTracker(t.provider)) {
        const got = await upsertTrackerEvidence(ws.trackers, t, commentId, text);
        if (!got) continue;
        id = got;
      } else if (t.provider === "linear") {
        const token = await Linear.liveToken(ws);
        if (!token) continue;
        id = await Linear.upsertComment(token, t.ticketUid ?? t.ticketKey, commentId, text);
      } else {
        if (!ws.jiraAccessToken) continue;
        id = await Jira.upsertComment(ws, t.ticketKey, commentId, text);
      }
      await db.update(itemTickets).set({ evidenceCommentId: id, evidenceHash: hash })
        .where(inArray(itemTickets.id, group.map(g => g.id)));
      posted++;
    } catch (err) {
      await onError(ws, err, `evidence ${t.provider} ${t.ticketKey}`);
    }
  }
  return posted;
}

// The daily sweep: every workspace with evidence on, every linked request.
// ARR moves with CRM syncs and new requests merge in, so this catches what
// the link-time refresh didn't.
export async function sweepEvidence(): Promise<{ workspaces: number; posted: number }> {
  const on = await db.select({ id: workspaces.id }).from(workspaces)
    .where(sql`(${workspaces.ticketSync} -> 'evidence' ->> 'enabled')::boolean IS NOT FALSE`);
  let posted = 0;
  for (const w of on) {
    const linked = await db.selectDistinct({ itemId: itemTickets.itemId }).from(itemTickets)
      .where(and(eq(itemTickets.workspaceId, w.id), isNotNull(itemTickets.ticketKey)));
    posted += await refreshEvidence(w.id, linked.map(l => l.itemId));
  }
  return { workspaces: on.length, posted };
}
