import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db, accounts, accountUsers, items, productAreas, replies, workspaces } from "@crumb/db";
import { moderate, maskProfanity, similarPosts, FLAG_AT } from "@/lib/portal/moderation";
import { readPortal, readSort } from "@/lib/portal/config";
import {
  accountNameForEmail, addComment, approvalQueue, createPost, getPost, listPosts, moderatePost,
  portalWorkspace, postComments, readSessionValue, readSignInToken, sessionValue, signInToken,
  teamBoardAccount, toggleVote, upsertPortalUser, COMMUNITY_ACCOUNT, TEAM_BOARD,
} from "@/lib/portal/server";

describe("portal moderation", () => {
  it("passes plain feedback", () => {
    const m = moderate({ title: "Export roadmap to CSV", body: "We need this for our quarterly review." });
    expect(m.score).toBeLessThan(FLAG_AT);
    expect(m.flags).toEqual([]);
  });

  it("flags link-heavy spam", () => {
    const m = moderate({ title: "Best casino bonus", body: "http://a.example http://b.example http://c.example click here" });
    expect(m.score).toBeGreaterThanOrEqual(FLAG_AT);
    expect(m.flags.join(" ")).toMatch(/links/);
  });

  it("masks profanity as whole words only", () => {
    expect(maskProfanity("this is shit")).toBe("this is s***");
    expect(maskProfanity("Scunthorpe class assessment")).toBe("Scunthorpe class assessment");
  });

  it("flags a burst of posts", () => {
    expect(moderate({ title: "Dark mode please", body: "", recentByAuthor: 3 }).flags).toContain("many posts in an hour");
  });

  it("finds similar posts by shared words", () => {
    const posts = [{ title: "Dark mode for the dashboard" }, { title: "Export to CSV" }, { title: "Slack alerts" }];
    expect(similarPosts("dashboard dark theme", posts).map(p => p.title)).toEqual(["Dark mode for the dashboard"]);
    expect(similarPosts("hi", posts)).toEqual([]);
  });
});

describe("portal config", () => {
  it("holds every post unless an admin picks flagged", () => {
    expect(readPortal(null)).toEqual({ enabled: false, approval: "all", boards: [], privateAccounts: [] });
    expect(readPortal({ enabled: true, approval: "flagged" }).approval).toBe("flagged");
    expect(readPortal({ approval: "bogus" as never }).approval).toBe("all");
  });
  it("reads sorts", () => {
    expect(readSort("new")).toBe("new");
    expect(readSort("x")).toBe("top");
  });
});

describe("portal sign-in tokens", () => {
  const ws = { id: randomUUID(), signingSecret: "s".repeat(64) };
  it("round-trips and expires the emailed link", () => {
    const t = signInToken(ws, "a@b.co", "Ann", 1_000_000);
    expect(readSignInToken(ws, t, 1_000_000)).toEqual({ email: "a@b.co", name: "Ann" });
    expect(readSignInToken(ws, t, 1_000_000 + 31 * 60_000)).toBeNull();
    expect(readSignInToken({ ...ws, signingSecret: "x" }, t, 1_000_000)).toBeNull();
    expect(readSignInToken(ws, `${t}x`, 1_000_000)).toBeNull();
  });
  it("round-trips the session cookie and rejects edits", () => {
    const v = sessionValue(ws, "user-1", 1_000_000);
    expect(readSessionValue(ws, v, 1_000_000)).toBe("user-1");
    expect(readSessionValue(ws, v.replace("user-1", "user-2"), 1_000_000)).toBeNull();
    expect(readSessionValue({ ...ws, id: randomUUID() }, v, 1_000_000)).toBeNull();
  });
});

describe("portal posts (db)", () => {
  const made: string[] = [];
  afterAll(async () => {
    if (made.length) await db.delete(workspaces).where(inArray(workspaces.id, made));
  });

  async function makeWs(approval: "all" | "flagged") {
    const [ws] = await db.insert(workspaces).values({
      slug: `portal-${randomUUID().slice(0, 8)}`, name: "Acme", publicPagesEnabled: true,
      portal: { enabled: true, approval },
    }).returning();
    made.push(ws!.id);
    return (await portalWorkspace(ws!.slug))!;
  }

  it("is closed while the public pages or the portal are off", async () => {
    const ws = await makeWs("all");
    await db.update(workspaces).set({ portal: { enabled: false } }).where(eq(workspaces.id, ws.id));
    expect(await portalWorkspace(ws.slug)).toBeNull();
  });

  it("puts free mail in Community and company mail with colleagues", async () => {
    const ws = await makeWs("all");
    expect(await accountNameForEmail(ws.id, "x@gmail.com")).toBe(COMMUNITY_ACCOUNT);
    expect(await accountNameForEmail(ws.id, "x@initech.io")).toBe("Initech");
    const [acct] = await db.insert(accounts).values({ workspaceId: ws.id, name: "Initech Corp" }).returning();
    await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: acct!.id, email: "boss@initech.io", name: "Boss", initials: "B" });
    expect(await accountNameForEmail(ws.id, "new@initech.io")).toBe("Initech Corp");
  });

  it("holds a post for approval, then shows it with the poster's vote", async () => {
    const ws = await makeWs("all");
    const me = await upsertPortalUser(ws, "ann@gmail.com", "Ann");
    const r = await createPost(ws, me, { title: "Dark mode for the dashboard", body: "Night shifts.", boardId: null });
    expect(r).toMatchObject({ ok: true, held: true });
    expect(await listPosts(ws, { viewerId: me, sort: "top" })).toEqual([]);
    expect((await approvalQueue(ws.id)).map(q => q.title)).toEqual(["Dark mode for the dashboard"]);

    const [it] = await db.select().from(items).where(eq(items.workspaceId, ws.id));
    expect(it!.source).toBe("portal");
    await moderatePost(ws.id, it!.id, "approve");
    const [post] = await listPosts(ws, { viewerId: me, sort: "top" });
    expect(post).toMatchObject({ title: "Dark mode for the dashboard", votes: 1, voted: true, author: "Ann" });
    // Public shape: no account name anywhere in it.
    expect(JSON.stringify(post)).not.toContain(COMMUNITY_ACCOUNT);
  });

  it("shows a clean post at once in flagged mode and holds spam", async () => {
    const ws = await makeWs("flagged");
    const me = await upsertPortalUser(ws, "bob@gmail.com", "Bob");
    expect(await createPost(ws, me, { title: "Export roadmap to CSV", body: "", boardId: null })).toMatchObject({ ok: true, held: false });
    expect(await createPost(ws, me, { title: "casino casino", body: "http://a.x http://b.x http://c.x", boardId: null })).toMatchObject({ ok: true, held: true });
  });

  it("toggles votes and keeps comments and locks", async () => {
    const ws = await makeWs("flagged");
    const ann = await upsertPortalUser(ws, "ann2@gmail.com", "Ann");
    const bob = await upsertPortalUser(ws, "bob2@gmail.com", "Bob");
    const r = await createPost(ws, ann, { title: "Slack alerts for new ideas", body: "", boardId: null });
    if (!r.ok) throw new Error(r.error);
    const post = (await getPost(ws, r.shortId, bob))!;
    expect(await toggleVote(ws, bob, post.id)).toEqual({ voted: true, votes: 2 });
    expect(await toggleVote(ws, bob, post.id)).toEqual({ voted: false, votes: 1 });

    expect(await addComment(ws, bob, post.id, "Yes please")).toEqual({ ok: true, held: false });
    expect((await postComments(post)).map(c => c.body)).toEqual(["Yes please"]);
    // A flagged comment becomes an internal note, never public.
    expect(await addComment(ws, bob, post.id, "casino casino http://a.x http://b.x http://c.x")).toEqual({ ok: true, held: true });
    expect((await postComments(post)).length).toBe(1);
    const internal = await db.select().from(replies).where(eq(replies.itemId, post.id));
    expect(internal.some(x => x.internal && x.body.startsWith("Held portal comment"))).toBe(true);

    await moderatePost(ws.id, post.id, "lock");
    expect(await addComment(ws, bob, post.id, "more")).toEqual({ ok: false, error: "Comments are closed on this idea." });
  });

  it("files posts on a board and filters by it, sub-areas included", async () => {
    const ws0 = await makeWs("flagged");
    const [theme] = await db.insert(productAreas).values({ workspaceId: ws0.id, name: "Reporting" }).returning();
    const [area] = await db.insert(productAreas).values({ workspaceId: ws0.id, name: "Exports", parentId: theme!.id }).returning();
    await db.update(workspaces).set({ portal: { enabled: true, approval: "flagged", boards: [theme!.id] } }).where(eq(workspaces.id, ws0.id));
    const ws = (await portalWorkspace(ws0.slug))!;
    const me = await upsertPortalUser(ws, "cy@gmail.com", "Cy");
    await createPost(ws, me, { title: "Board post here", body: "", boardId: theme!.id });
    const r = await createPost(ws, me, { title: "Other post here", body: "", boardId: null });
    if (!r.ok) throw new Error(r.error);
    await db.update(items).set({ productAreaId: area!.id }).where(eq(items.shortId, r.shortId));
    await createPost(ws, me, { title: "Off board post", body: "", boardId: null });
    const onBoard = await listPosts(ws, { viewerId: null, sort: "new", board: theme!.id });
    expect(onBoard.map(p => p.title).sort()).toEqual(["Board post here", "Other post here"]);
  });

  it("keeps a private board's posts inside the account", async () => {
    const ws0 = await makeWs("flagged");
    const ann = await upsertPortalUser(ws0, "ann@globex.io", "Ann");
    const ann2 = await upsertPortalUser(ws0, "lee@globex.io", "Lee");
    const out = await upsertPortalUser(ws0, "zed@gmail.com", "Zed");
    const [u] = await db.select({ accountId: accountUsers.accountId }).from(accountUsers).where(eq(accountUsers.id, ann));
    await db.update(workspaces).set({ portal: { enabled: true, approval: "flagged", privateAccounts: [u!.accountId] } }).where(eq(workspaces.id, ws0.id));
    const ws = (await portalWorkspace(ws0.slug))!;
    expect(await teamBoardAccount(ws, ann)).toBe(u!.accountId);
    expect(await teamBoardAccount(ws, out)).toBeNull();

    const r = await createPost(ws, ann, { title: "Our SSO request", body: "", boardId: TEAM_BOARD });
    if (!r.ok) throw new Error(r.error);
    await createPost(ws, ann, { title: "Public idea here", body: "", boardId: null });
    // Someone outside can't post to it: the post lands public.
    const o = await createPost(ws, out, { title: "Sneaky post here", body: "", boardId: TEAM_BOARD });
    if (!o.ok) throw new Error(o.error);

    const titles = async (viewerId: string | null, board?: string) =>
      (await listPosts(ws, { viewerId, sort: "new", board })).map(p => p.title).sort();
    expect(await titles(ann2)).toEqual(["Our SSO request", "Public idea here", "Sneaky post here"]);
    expect(await titles(ann2, TEAM_BOARD)).toEqual(["Our SSO request"]);
    expect(await titles(out)).toEqual(["Public idea here", "Sneaky post here"]);
    expect(await titles(null)).toEqual(["Public idea here", "Sneaky post here"]);
    expect(await getPost(ws, r.shortId, out)).toBeNull();
    expect(await getPost(ws, r.shortId, null)).toBeNull();
    const post = (await getPost(ws, r.shortId, ann2))!;
    expect(post.private).toBe(true);
    expect(await toggleVote(ws, out, post.id)).toBeNull();
    expect(await addComment(ws, out, post.id, "hi")).toMatchObject({ ok: false });
    expect(await toggleVote(ws, ann2, post.id)).toEqual({ voted: true, votes: 2 });
  });
});
