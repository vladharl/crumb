import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, accounts, accountUsers, changelogEntries, items, statusEvents, workspaces } from "@crumb/db";
import { atomXml, cleanLinks, cleanVersion, entryHtml, linkLabel, rssXml, type FeedEntry } from "@/lib/changelog-release";
import { shippedSinceLastEntry } from "@/lib/changelog";
import { feedResponse } from "@/lib/changelog-feed";

describe("release metadata", () => {
  it("labels GitHub links by number and others by host", () => {
    expect(linkLabel("https://github.com/acme/app/pull/42")).toBe("Pull request #42");
    expect(linkLabel("https://github.com/acme/app/issues/7#x")).toBe("Issue #7");
    expect(linkLabel("https://www.docs.acme.com/sso")).toBe("docs.acme.com");
  });
  it("keeps only http(s) links, five at most", () => {
    const raw = [
      { url: "javascript:alert(1)" }, { url: "ftp://x.y" }, { url: "not a url" },
      ...Array.from({ length: 7 }, (_, i) => ({ url: `https://a.test/${i}`, label: i === 0 ? " Docs " : "" })),
    ];
    const out = cleanLinks(raw);
    expect(out).toHaveLength(5);
    expect(out[0]).toEqual({ label: "Docs", url: "https://a.test/0" });
    expect(out[1]!.label).toBe("a.test");
    expect(cleanLinks("nope")).toEqual([]);
  });
  it("trims versions", () => {
    expect(cleanVersion("  2.4.0 ")).toBe("2.4.0");
    expect(cleanVersion("   ")).toBeNull();
  });
});

describe("feeds", () => {
  const e: FeedEntry = {
    id: "11111111-1111-1111-1111-111111111111", title: "SSO <beta> & more", body: "Line one\nline two\n\nSecond para",
    version: "2.4.0", links: [{ label: "Pull request #42", url: "https://github.com/a/b/pull/42?x=1&y=2" }],
    publishedAt: new Date("2026-12-18T15:00:00Z"),
  };
  const src = { name: "Acme", pageUrl: "https://c.test/acme/changelog", selfUrl: "https://c.test/acme/changelog/rss.xml" };
  it("escapes everything that goes in the XML", () => {
    const rss = rssXml(src, [e]);
    expect(rss).toContain("<title>SSO &lt;beta&gt; &amp; more (2.4.0)</title>");
    expect(rss).toContain("<pubDate>Fri, 18 Dec 2026 15:00:00 GMT</pubDate>");
    expect(rss).not.toMatch(/<beta>/);
    expect(rss).toContain(`<link>https://c.test/acme/changelog#${e.id}</link>`);
    const atom = atomXml(src, [e]);
    expect(atom).toContain(`<id>urn:uuid:${e.id}</id>`);
    expect(atom).toContain("<updated>2026-12-18T15:00:00.000Z</updated>");
  });
  it("turns the body into paragraphs with the links", () => {
    expect(entryHtml(e)).toBe('<p>Line one<br/>line two</p><p>Second para</p><p><a href="https://github.com/a/b/pull/42?x=1&amp;y=2">Pull request #42</a></p>');
  });
});

describe("feed routes and what shipped", () => {
  let ws: { id: string; slug: string };
  beforeAll(async () => {
    const slug = `cl-${randomUUID().slice(0, 8)}`;
    [ws] = await db.insert(workspaces).values({ slug, name: "Feed Co", publicPagesEnabled: true }).returning({ id: workspaces.id, slug: workspaces.slug }) as [{ id: string; slug: string }];
    await db.insert(changelogEntries).values([
      { workspaceId: ws.id, title: "Public one", body: "Hi", version: "1.2.0", links: [{ label: "Docs", url: "https://d.test" }], publishedAt: new Date(Date.now() - 5 * 86400_000) },
      { workspaceId: ws.id, title: "Internal one", isPublic: false, publishedAt: new Date(Date.now() - 4 * 86400_000) },
      { workspaceId: ws.id, title: "Still a draft" },
    ]);
    const [a] = await db.insert(accounts).values({ workspaceId: ws.id, name: "Acme" }).returning({ id: accounts.id });
    const [p] = await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: a!.id, email: "p@acme.test", name: "P", initials: "P" }).returning({ id: accountUsers.id });
    let seq = 1;
    const item = async (title: string, status: string, daysAgo: number | null) => {
      const [i] = await db.insert(items).values({ workspaceId: ws.id, accountId: a!.id, submitterId: p!.id, seq, shortId: `FB-${seq++}`, title, body: "", type: "idea", status }).returning({ id: items.id });
      if (daysAgo !== null) await db.insert(statusEvents).values({ itemId: i!.id, fromStatus: "planned", toStatus: "shipped", at: new Date(Date.now() - daysAgo * 86400_000) });
    };
    await item("Dark mode", "shipped", 2);
    await item("CSV export", "shipped", 1);
    await item("Old thing", "shipped", 10);      // before the last published entry
    await item("Reopened", "planned", 1);        // shipped then moved back
  });
  afterAll(async () => { await db.delete(workspaces).where(eq(workspaces.id, ws.id)); });

  it("serves only published public entries", async () => {
    const r = await feedResponse(new Request(`http://localhost/${ws.slug}/changelog/rss.xml`), ws.slug, "rss");
    expect(r.headers.get("content-type")).toMatch(/rss\+xml/);
    const xml = await r.text();
    expect(xml).toContain("Public one (1.2.0)");
    expect(xml).not.toContain("Internal one");
    expect(xml).not.toContain("Still a draft");
    const atom = await (await feedResponse(new Request(`http://localhost/x`), ws.slug, "atom")).text();
    expect(atom).toContain("<feed xmlns");
  });
  it("404s while the public pages are off", async () => {
    await db.update(workspaces).set({ publicPagesEnabled: false }).where(eq(workspaces.id, ws.id));
    expect((await feedResponse(new Request("http://localhost/x"), ws.slug, "rss")).status).toBe(404);
    await db.update(workspaces).set({ publicPagesEnabled: true }).where(eq(workspaces.id, ws.id));
  });
  it("lists what shipped since the last published entry", async () => {
    const r = await shippedSinceLastEntry(ws.id);
    expect(r.shipped.map((s) => s.title)).toEqual(["CSV export", "Dark mode"]);
  });
});

describe("widget what's new meta", () => {
  it("shows version and http links only, escaped", async () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", { currentScript: null, scripts: [] });
    const w = await import("../../../widget/src/widget");
    const html = w.newsMetaHtml({ version: "<2>", links: [{ label: "PR", url: "https://x.test/?a=1&b=2" }, { label: "bad", url: "javascript:x" }] });
    expect(html).toContain("&lt;2&gt;");
    expect(html).toContain('href="https://x.test/?a=1&amp;b=2"');
    expect(html).not.toContain("javascript");
    expect(w.newsMetaHtml({})).toBe("");
  });
});
