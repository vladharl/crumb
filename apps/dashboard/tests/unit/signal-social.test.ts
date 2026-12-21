import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, signals, signalSources, workspaces } from "@crumb/db";
import { discourseRecord, forumBase, matchesQuery, redditRecord, subredditList, xQuery, xRecord } from "@/lib/signals/social";
import { syncSignalSource } from "@/lib/signals/sync";
import { seal } from "@/lib/crypto-at-rest";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const made: string[] = [];
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => { for (const id of made) await db.delete(workspaces).where(eq(workspaces.id, id)); });

async function ws() {
  const [w] = await db.insert(workspaces).values({ slug: `soc-${randomUUID().slice(0, 8)}`, name: "Social" }).returning();
  made.push(w!.id);
  return w!.id;
}
const rows = (id: string) => db.select().from(signals).where(eq(signals.workspaceId, id));

describe("social records", () => {
  it("cleans settings and maps posts", () => {
    expect(subredditList("r/acme, /r/androidapps  iphone, bad-name!, acme")).toEqual(["acme", "androidapps", "iphone"]);
    expect(subredditList(["acme", "x"])).toEqual(["acme"]);
    expect(xQuery("acme app, @acmeapp")).toBe("(\"acme app\" OR @acmeapp) -is:retweet");
    expect(matchesQuery("Login CRASH again", "crash, sync")).toBe(true);
    expect(matchesQuery("Love it", "crash, sync")).toBe(false);
    expect(matchesQuery("anything", "")).toBe(true);
    expect(forumBase("http://forum.acme.com")).toBeNull();
    expect(forumBase("https://user:pw@forum.acme.com")).toBeNull();
    expect(forumBase("https://acme.com/community/")!.pathname).toBe("/community");
    expect(redditRecord({ id: "a", name: "t3_a", title: "NSFW", created_utc: 1, over_18: true })).toBeNull();
    expect(redditRecord({ id: "a", name: "t3_a", title: "Crash", selftext: "On 4.2", author: "[deleted]", created_utc: 1_700_000_000, permalink: "/r/acme/comments/a/x/" }))
      .toMatchObject({ externalId: "t3_a", title: "Crash", body: "On 4.2", author: null, url: "https://www.reddit.com/r/acme/comments/a/x/" });
    expect(xRecord({ id: "9", text: "slow sync", author_id: "u1", lang: "und" }, new Map([["u1", "kim"]])))
      .toMatchObject({ author: "@kim", lang: null, url: "https://x.com/kim/status/9" });
    const base = forumBase("https://forum.acme.com")!;
    expect(discourseRecord({ id: 5, cooked: "<p>Sync is <b>slow</b> &amp; flaky</p><script>x()</script>", topic_id: 7, topic_slug: "sync", post_number: 2 }, base))
      .toMatchObject({ body: "Sync is slow & flaky", title: null, url: "https://forum.acme.com/t/sync/7/2" });
    expect(discourseRecord({ id: 6, cooked: "<p>x</p>", post_type: 3 }, base)).toBeNull();
  });
});

describe("social sync", () => {
  it("searches Reddit with app credentials, then only newer posts", async () => {
    const id = await ws();
    const [src] = await db.insert(signalSources).values({ workspaceId: id, kind: "reddit", name: "Reddit", config: { query: "acme, acme app", subreddits: ["acme", "iphone"] }, secret: seal("cid:csecret") }).returning();
    const t = Math.floor(Date.now() / 1000);
    const seen: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: URL | string, init?: RequestInit) => {
      const u = new URL(String(url)); seen.push(u);
      const h = init?.headers as Record<string, string>;
      if (u.pathname === "/api/v1/access_token") {
        expect(h.authorization).toBe(`Basic ${Buffer.from("cid:csecret").toString("base64")}`);
        return json({ access_token: "tok" });
      }
      expect(h.authorization).toBe("Bearer tok");
      if (!u.searchParams.get("after")) return json({ data: { children: [
        { kind: "t3", data: { id: "b", name: "t3_b", title: "Acme crashes", created_utc: t - 60 } },
      ], after: "t3_b" } });
      return json({ data: { children: [{ kind: "t3", data: { id: "a", name: "t3_a", title: "Acme sync slow", created_utc: t - 120 } }], after: null } });
    }));
    expect(await syncSignalSource(src!.id)).toEqual({ ok: true, written: 2, more: false });
    const search = seen.find(u => u.pathname.endsWith("/search"))!;
    expect(search.pathname).toBe("/r/acme+iphone/search");
    expect(search.searchParams.get("q")).toBe("acme OR \"acme app\"");
    expect(search.searchParams.get("restrict_sr")).toBe("1");
    const [after] = await db.select().from(signalSources).where(eq(signalSources.id, src!.id));
    expect(after!.cursor).toBe(String(t - 60));
    expect((await rows(id)).map(r => r.kind)).toEqual(["reddit", "reddit"]);
  });

  it("reads X with since_id and caps the first run", async () => {
    const id = await ws();
    const [src] = await db.insert(signalSources).values({ workspaceId: id, kind: "x", name: "X", config: { query: "acme" }, secret: seal("bearer-1") }).returning();
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: URL | string) => {
      const u = new URL(String(url)); calls++;
      expect(u.pathname).toBe("/2/tweets/search/recent");
      if (u.searchParams.get("since_id")) return json({ meta: { result_count: 0 } });
      const n = calls;
      return json({ data: [{ id: `18${n}0000000000000000`, text: `post ${n}`, author_id: "u", created_at: new Date().toISOString() }],
        includes: { users: [{ id: "u", username: "kim" }] }, meta: { newest_id: `18${n}0000000000000000`, next_token: `n${n}` } });
    }));
    expect(await syncSignalSource(src!.id)).toEqual({ ok: true, written: 2, more: false });
    expect(calls).toBe(2); // first run: two pages at most
    const [after] = await db.select().from(signalSources).where(eq(signalSources.id, src!.id));
    expect(after!.cursor).toBe("1820000000000000000");
    await db.update(signalSources).set({ lastSyncedAt: null }).where(eq(signalSources.id, src!.id));
    expect(await syncSignalSource(src!.id)).toEqual({ ok: true, written: 0, more: false });
    expect(after!.cursor).toBe("1820000000000000000");
  });

  it("reads a public Discourse forum and filters by keyword", async () => {
    const id = await ws();
    const [src] = await db.insert(signalSources).values({ workspaceId: id, kind: "discourse", name: "Forum", config: { baseUrl: "https://forum.acme.com", query: "sync" } }).returning();
    vi.stubGlobal("fetch", vi.fn(async (url: URL | string, init?: RequestInit) => {
      const u = new URL(String(url));
      expect(u.toString()).toBe("https://forum.acme.com/posts.json");
      expect((init?.headers as Record<string, string>)["Api-Key"]).toBeUndefined();
      return json({ latest_posts: [
        { id: 12, cooked: "<p>Sync broke</p>", topic_id: 3, topic_slug: "s", topic_title: "Sync", post_number: 1, created_at: new Date().toISOString() },
        { id: 11, cooked: "<p>Love it</p>", topic_id: 2, post_number: 1, created_at: new Date().toISOString() },
      ] });
    }));
    expect(await syncSignalSource(src!.id)).toEqual({ ok: true, written: 1, more: false });
    const [after] = await db.select().from(signalSources).where(eq(signalSources.id, src!.id));
    expect(after!.cursor).toBe("12");
    expect((await rows(id))[0]).toMatchObject({ externalId: "12", title: "Sync", url: "https://forum.acme.com/t/s/3/1" });
  });
});
