import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db, accounts, accountUsers, inboundCaptures, items, itemTickets, workspaces } from "@crumb/db";

// Every GitHub call answered here: installation token, labels, comments.
const calls = vi.hoisted(() => [] as Array<{ url: string; method: string; body?: string }>);
vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
  calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? String(init.body) : undefined });
  if (String(url).includes("/access_tokens")) return new Response(JSON.stringify({ token: "t", expires_at: "" }), { status: 201 });
  return new Response("{}", { status: 200 });
});
vi.mock("@/lib/integrations/github", async (orig) => {
  const real = await orig<typeof import("@/lib/integrations/github")>();
  const api = (_id: string, path: string, init?: RequestInit) => fetch(`https://api.github.com${path}`, init);
  return { ...real, githubApi: api, githubGraphql: async () => ({}) };
});

import { fromDiscussion, fromIssue, ingestGithubPost, noreplyEmail, toRecord, wanted, writeBackStatus } from "@/lib/integrations/github-ingest";
import { readGithubIngest, statusComment } from "@/lib/integrations/github-ingest-config";
import { COMMUNITY_ACCOUNT } from "@/lib/portal/server";

const issue = (over: Record<string, unknown> = {}) => fromIssue("acme/app", {
  number: 7, node_id: "I_kw7", title: "Dark mode", body: "Please add dark mode", html_url: "https://github.com/acme/app/issues/7",
  state: "open", user: { login: "octo", id: 42, type: "User" }, author_association: "NONE", labels: [{ name: "enhancement" }],
  created_at: "2026-12-20T10:00:00Z", reactions: { "+1": 3 }, ...over,
} as Parameters<typeof fromIssue>[1]);

describe("github ingest rules", () => {
  const cfg = readGithubIngest({ repos: ["acme/app"] });
  it("is off until repos are picked, then reads both kinds", () => {
    expect(readGithubIngest(null)).toMatchObject({ repos: [], issues: true, discussions: true, writeBack: false });
    expect(wanted(readGithubIngest(null), issue())).toBe(false);
    expect(wanted(cfg, issue())).toBe(true);
  });
  it("skips the team, bots, pull requests, other repos and other labels", () => {
    expect(wanted(cfg, issue({ author_association: "MEMBER" }))).toBe(false);
    expect(wanted(cfg, issue({ user: { login: "dependabot[bot]", id: 1, type: "Bot" } }))).toBe(false);
    expect(wanted(cfg, issue({ pull_request: {} }))).toBe(false);
    expect(wanted(readGithubIngest({ repos: ["acme/other"] }), issue())).toBe(false);
    expect(wanted(readGithubIngest({ repos: ["acme/app"], label: "idea" }), issue())).toBe(false);
    expect(wanted(readGithubIngest({ repos: ["acme/app"], label: "Enhancement" }), issue())).toBe(true);
    expect(wanted(readGithubIngest({ repos: ["acme/app"], discussions: false }), fromDiscussion("acme/app", {
      number: 1, node_id: "D_1", title: "x", body: "", html_url: "https://github.com/acme/app/discussions/1",
      user: { login: "octo", id: 42 }, created_at: "2026-12-20T10:00:00Z",
    }))).toBe(false);
  });
  it("names the author by noreply address and the Community account", () => {
    const r = toRecord(issue());
    expect(r.authorEmail).toBe(noreplyEmail({ login: "octo", id: 42 }));
    expect(r.authorEmail).toBe("42+octo@users.noreply.github.com");
    expect(r.accountName).toBe(COMMUNITY_ACCOUNT);
    expect(r.text).toContain("3 👍 on GitHub");
  });
  it("has a comment only for the statuses it labels", () => {
    expect(statusComment("Acme", "shipped")).toMatch(/shipped/);
    expect(statusComment("Acme", "review")).toBeNull();
  });
});

describe("github ingest (db)", () => {
  const made: string[] = [];
  afterAll(async () => { if (made.length) await db.delete(workspaces).where(inArray(workspaces.id, made)); });

  it("holds a new community issue for review once, with no AI", async () => {
    const [ws] = await db.insert(workspaces).values({
      slug: `gh-${randomUUID().slice(0, 8)}`, name: "Acme", githubAppInstallId: "99", githubIngest: { repos: ["acme/app"] },
    }).returning();
    made.push(ws!.id);
    expect(await ingestGithubPost(ws!, issue())).toBe("ingested");
    expect(await ingestGithubPost(ws!, issue())).toBe("ingested");
    const caps = await db.select().from(inboundCaptures).where(eq(inboundCaptures.workspaceId, ws!.id));
    expect(caps).toHaveLength(1);
    expect(caps[0]).toMatchObject({ source: "github", status: "pending", fromEmail: "42+octo@users.noreply.github.com" });
    expect(await ingestGithubPost(ws!, issue({ author_association: "OWNER", node_id: "I_other" }))).toBe("skipped");
  });

  it("labels and comments on a linked issue when write-back is on", async () => {
    calls.length = 0;
    const ws = { id: randomUUID(), name: "Acme", githubAppInstallId: "99", githubRepos: null, githubIngest: { repos: ["acme/app"], writeBack: true } };
    await writeBackStatus(ws, { ticketKey: "acme/app#7", ticketUid: "I_kw7" }, "planned");
    const posts = calls.filter(c => c.method === "POST" && c.url.startsWith("https://api.github.com/repos"));
    expect(posts.map(c => c.url)).toEqual([
      "https://api.github.com/repos/acme/app/issues/7/labels",
      "https://api.github.com/repos/acme/app/issues/7/comments",
    ]);
    expect(posts[0]!.body).toContain("status: planned");
    expect(calls.some(c => c.method === "DELETE" && c.url.endsWith(encodeURIComponent("status: shipped")))).toBe(true);
    calls.length = 0;
    await writeBackStatus({ ...ws, githubIngest: { writeBack: false } }, { ticketKey: "acme/app#7", ticketUid: null }, "planned");
    await writeBackStatus(ws, { ticketKey: "acme/app#7", ticketUid: null }, "review");
    expect(calls).toHaveLength(0);
  });

  it("links an accepted capture's request to the issue", async () => {
    const [ws] = await db.insert(workspaces).values({
      slug: `gh-${randomUUID().slice(0, 8)}`, name: "Acme", githubAppInstallId: "98", githubIngest: { repos: ["acme/app"] },
    }).returning();
    made.push(ws!.id);
    const [acct] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Community" }).returning();
    const [au] = await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: acct!.id, email: "a@b.co", name: "A", initials: "A" }).returning();
    const [it] = await db.insert(items).values({ workspaceId: ws!.id, accountId: acct!.id, submitterId: au!.id, seq: 1, shortId: "FB-1", title: "Dark mode", type: "idea" }).returning();
    // As the decision engine records an attach to an existing request.
    await db.insert(inboundCaptures).values({
      workspaceId: ws!.id, source: "github", externalId: "issue:I_kw8#0", body: "x", status: "accepted", duplicateOfItemId: it!.id,
    });
    await ingestGithubPost(ws!, issue({ node_id: "I_kw8", number: 8 }));
    const links = await db.select().from(itemTickets).where(and(eq(itemTickets.itemId, it!.id), eq(itemTickets.provider, "github")));
    expect(links.map(l => l.ticketKey)).toEqual(["acme/app#8"]);
  });
});
