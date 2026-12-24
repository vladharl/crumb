import "server-only";
import { and, eq, isNotNull, like, or } from "drizzle-orm";
import { db, inboundCaptures, workspaces, type Workspace } from "@crumb/db";
import { ingestRecord } from "@/lib/feedback/ingest";
import { linkTicket } from "@/lib/item-tickets";
import type { FeedbackRecord } from "@/lib/integrations/feedback/types";
import { COMMUNITY_ACCOUNT } from "@/lib/portal/server";
import { log } from "@/lib/log";
import { integrationsAllowed } from "@/lib/entitlements";
import { githubApi, githubGraphql, issueTicketRef } from "./github";
import { githubAccess, nameInScope, type GithubAccess } from "./github-scope";
import { STATUS_LABEL, TEAM_ASSOCIATIONS, readGithubIngest, statusComment, type GithubIngest } from "./github-ingest-config";

// GitHub community ingest: issues and discussions people open on the
// workspace's chosen repositories come into the inbox through the same
// decision engine as the support connectors (lib/feedback/ingest), so they are
// deduped against what's already there. New posts arrive by webhook
// (app/api/integrations/github/webhook); an hourly pull catches anything a
// webhook missed. Each request made from a post links back to it, so status
// can be written back (writeBackStatus) and a closed issue shows in Crumb.

const SOURCE = "github" as const;
const FIRST_LOOKBACK_DAYS = 7;

type Author = { login: string; id: number; type?: string };

export type GithubPost = {
  kind: "issue" | "discussion";
  repo: string;
  number: number;
  nodeId: string;
  title: string;
  body: string;
  url: string;
  author: Author | null;
  association: string | null;
  labels: string[];
  createdAt: string;
  reactions: number; // 👍 count
  state: string;
  isPullRequest?: boolean;
};

// The author's GitHub noreply address: a real GitHub format that never
// reaches a mailbox, so the person has one stable identity in Crumb.
export const noreplyEmail = (a: Author) => `${a.id}+${a.login.toLowerCase()}@users.noreply.github.com`;

export const postKey = (p: Pick<GithubPost, "kind" | "repo" | "number">) =>
  p.kind === "issue" ? issueTicketRef(p.repo, p.number) : `${p.repo}/discussions/${p.number}`;

// Should this post come in? Pure, so the webhook and the pull agree.
export function wanted(cfg: GithubIngest, p: GithubPost): boolean {
  if (!cfg.repos.some(r => r.toLowerCase() === p.repo.toLowerCase())) return false;
  if (p.kind === "issue" ? !cfg.issues : !cfg.discussions) return false;
  if (p.isPullRequest) return false;
  if (!p.author || p.author.type === "Bot" || p.author.login.endsWith("[bot]")) return false;
  if (p.association && TEAM_ASSOCIATIONS.has(p.association)) return false;
  if (p.kind === "issue" && cfg.label && !p.labels.some(l => l.toLowerCase() === cfg.label!.toLowerCase())) return false;
  return true;
}

export function toRecord(p: GithubPost): FeedbackRecord {
  const votes = p.reactions > 0 ? `\n\n(${p.reactions} 👍 on GitHub)` : "";
  return {
    externalId: `${p.kind}:${p.nodeId}`,
    authorEmail: p.author ? noreplyEmail(p.author) : null,
    authorName: p.author?.login ?? null,
    subject: p.title,
    text: `${(p.body ?? "").trim() || p.title}${votes}`,
    url: p.url,
    occurredAt: new Date(p.createdAt),
    raw: { repo: p.repo, number: p.number, kind: p.kind, labels: p.labels },
    accountName: COMMUNITY_ACCOUNT,
  };
}

// The requests a post turned into (made, or the one it was a duplicate of).
async function itemsFor(ws: Pick<Workspace, "id">, externalId: string): Promise<string[]> {
  const prefix = externalId.replace(/([%_\\])/g, "\\$1") + "#%";
  const rows = await db
    .select({ created: inboundCaptures.createdItemId, dup: inboundCaptures.duplicateOfItemId })
    .from(inboundCaptures)
    .where(and(
      eq(inboundCaptures.workspaceId, ws.id), eq(inboundCaptures.source, SOURCE), like(inboundCaptures.externalId, prefix),
      eq(inboundCaptures.status, "accepted"), or(isNotNull(inboundCaptures.createdItemId), isNotNull(inboundCaptures.duplicateOfItemId)),
    ));
  return [...new Set(rows.map(r => r.dup ?? r.created).filter((x): x is string => !!x))];
}

export async function ingestGithubPost(ws: Workspace, p: GithubPost): Promise<"skipped" | "ingested"> {
  const cfg = readGithubIngest(ws.githubIngest);
  if (!wanted(cfg, p)) return "skipped";
  const record = toRecord(p);
  await ingestRecord(ws, SOURCE, record);
  for (const itemId of await itemsFor(ws, record.externalId)) {
    await linkTicket(ws.id, itemId, {
      provider: "github", key: postKey(p), uid: p.nodeId, url: p.url, status: p.state, project: p.repo,
    });
  }
  return "ingested";
}

// A teammate accepted a held GitHub capture: link its request to the post.
export async function linkGithubCapture(workspaceId: string, itemId: string, externalId: string | null, rawMeta: string | null): Promise<void> {
  const m = externalId?.match(/^(issue|discussion):([^#]+)#/);
  if (!m || !rawMeta) return;
  const meta = JSON.parse(rawMeta) as { url?: string; repo?: string; number?: number; kind?: string };
  if (!meta.repo || !meta.number) return;
  const kind = m[1] as "issue" | "discussion";
  await linkTicket(workspaceId, itemId, {
    provider: "github", key: postKey({ kind, repo: meta.repo, number: meta.number }), uid: m[2]!, url: meta.url ?? null, status: "open", project: meta.repo,
  });
}

// ─── webhook payloads ────────────────────────────────────────

type IssuePayload = {
  number: number; node_id: string; title: string; body: string | null; html_url: string; state: string;
  user: Author | null; author_association?: string; labels?: Array<{ name: string }>; created_at: string;
  reactions?: { "+1"?: number }; pull_request?: unknown;
};
type DiscussionPayload = {
  number: number; node_id: string; title: string; body: string | null; html_url: string; state?: string;
  user: Author | null; author_association?: string; created_at: string; reactions?: { "+1"?: number };
};

export function fromIssue(repo: string, i: IssuePayload): GithubPost {
  return {
    kind: "issue", repo, number: i.number, nodeId: i.node_id, title: i.title, body: i.body ?? "", url: i.html_url,
    author: i.user, association: i.author_association ?? null, labels: (i.labels ?? []).map(l => l.name),
    createdAt: i.created_at, reactions: i.reactions?.["+1"] ?? 0, state: i.state, isPullRequest: !!i.pull_request,
  };
}

export function fromDiscussion(repo: string, d: DiscussionPayload): GithubPost {
  return {
    kind: "discussion", repo, number: d.number, nodeId: d.node_id, title: d.title, body: d.body ?? "", url: d.html_url,
    author: d.user, association: d.author_association ?? null, labels: [], createdAt: d.created_at,
    reactions: d.reactions?.["+1"] ?? 0, state: d.state ?? "open",
  };
}

// ─── hourly pull ─────────────────────────────────────────────

const DISCUSSIONS_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    discussions(first: 50, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { number id title body url createdAt authorAssociation closed
        author { login ... on User { databaseId } ... on Bot { databaseId } __typename }
        reactions(content: THUMBS_UP) { totalCount } }
    }
  }
}`;
type DiscussionNode = {
  number: number; id: string; title: string; body: string; url: string; createdAt: string; authorAssociation: string; closed: boolean;
  author: { login: string; databaseId?: number; __typename: string } | null; reactions: { totalCount: number };
};

async function recentPosts(access: GithubAccess, repo: string, cfg: GithubIngest, since: string): Promise<GithubPost[]> {
  const out: GithubPost[] = [];
  if (cfg.issues) {
    const q = new URLSearchParams({ state: "all", sort: "created", direction: "desc", per_page: "100", since });
    if (cfg.label) q.set("labels", cfg.label);
    const r = await githubApi(access, `/repos/${repo}/issues?${q}`);
    if (!r.ok) throw new Error(`github_issues_failed: ${r.status}`);
    for (const i of (await r.json()) as IssuePayload[]) if (i.created_at > since) out.push(fromIssue(repo, i));
  }
  if (cfg.discussions) {
    const [owner, name] = repo.split("/");
    try {
      const d = await githubGraphql<{ repository: { discussions: { nodes: DiscussionNode[] } } | null }>(access, DISCUSSIONS_QUERY, { owner, name });
      for (const n of d.repository?.discussions.nodes ?? []) {
        if (n.createdAt <= since) continue;
        out.push({
          kind: "discussion", repo, number: n.number, nodeId: n.id, title: n.title, body: n.body, url: n.url,
          author: n.author ? { login: n.author.login, id: n.author.databaseId ?? 0, type: n.author.__typename } : null,
          association: n.authorAssociation, labels: [], createdAt: n.createdAt, reactions: n.reactions.totalCount,
          state: n.closed ? "closed" : "open",
        });
      }
    } catch (err) {
      // Discussions off on the repo, or the App lacks the Discussions permission.
      log.info("github ingest: discussions unavailable", { scope: "crumb/github-ingest", repo, err: String(err) });
    }
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function sweepGithubIngest(): Promise<{ workspaces: number; ingested: number }> {
  const rows = await db.select().from(workspaces).where(and(isNotNull(workspaces.githubAppInstallId), isNotNull(workspaces.githubIngest)));
  let ingested = 0, count = 0;
  for (const ws of rows) {
    const cfg = readGithubIngest(ws.githubIngest);
    const access = githubAccess(ws);
    const repos = cfg.repos.filter(r => nameInScope(ws.githubRepos, r));
    if (!repos.length || !access || !integrationsAllowed(ws)) continue;
    count++;
    const cursors = { ...cfg.cursors };
    for (const repo of repos) {
      const since = cursors[repo] ?? new Date(Date.now() - FIRST_LOOKBACK_DAYS * 86400_000).toISOString();
      try {
        for (const p of await recentPosts(access, repo, cfg, since)) {
          if ((await ingestGithubPost(ws, p)) === "ingested") ingested++;
          cursors[repo] = p.createdAt;
        }
        cursors[repo] ??= new Date().toISOString();
      } catch (err) {
        log.warn("github ingest: pull failed", { scope: "crumb/github-ingest", workspaceId: ws.id, repo, err: String(err) });
      }
    }
    await db.update(workspaces).set({ githubIngest: { ...ws.githubIngest, cursors } }).where(eq(workspaces.id, ws.id));
  }
  return { workspaces: count, ingested };
}

// ─── status write-back ───────────────────────────────────────

// Label and comment on a linked issue or discussion when a request's status
// moves, as the Crumb GitHub App. Off unless an admin turns it on.
export async function writeBackStatus(
  ws: Pick<Workspace, "id" | "name" | "githubAppInstallId" | "githubRepos" | "githubIngest">,
  ticket: { ticketKey: string; ticketUid: string | null },
  status: string,
): Promise<void> {
  const cfg = readGithubIngest(ws.githubIngest);
  const install = githubAccess(ws);
  const text = statusComment(ws.name, status);
  if (!cfg.writeBack || !install || !text) return;
  const disc = ticket.ticketKey.match(/^(.+\/.+)\/discussions\/(\d+)$/);
  if (disc) {
    if (!ticket.ticketUid) return;
    await githubGraphql(install, `mutation($id: ID!, $body: String!) { addDiscussionComment(input: { discussionId: $id, body: $body }) { comment { id } } }`,
      { id: ticket.ticketUid, body: text });
    return;
  }
  const m = ticket.ticketKey.match(/^(.+\/.+)#(\d+)$/);
  if (!m) return;
  const [, repo, num] = m;
  // Swap Crumb's status label: drop the others it owns, keep everyone else's.
  for (const old of Object.values(STATUS_LABEL)) {
    if (old === STATUS_LABEL[status]) continue;
    await githubApi(install, `/repos/${repo}/issues/${num}/labels/${encodeURIComponent(old)}`, { method: "DELETE" });
  }
  await githubApi(install, `/repos/${repo}/issues/${num}/labels`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ labels: [STATUS_LABEL[status]] }),
  });
  await githubApi(install, `/repos/${repo}/issues/${num}/comments`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: text }),
  });
}
