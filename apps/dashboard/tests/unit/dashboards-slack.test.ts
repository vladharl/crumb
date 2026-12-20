import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, dashboards, items, workspaces, workspaceUsers } from "@crumb/db";

vi.mock("next/headers", () => ({ headers: () => new Headers() }));
import { sendDashboards } from "@/lib/dashboards-db";
import { dashboardBlocks } from "@/lib/slack/channels";

// A dashboard on a Slack channel posts once per period, never shows ARR (the
// channel's readers are unknown), and escapes customer-written titles.
const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe("dashboard blocks", () => {
  it("escapes titles and links request ids", () => {
    const m = dashboardBlocks({
      title: "Weekly", when: "This week in Crumb", url: "https://crumb.test/insights/dashboards/x",
      sections: [{ heading: "Top requests to build", total: 1, lines: [{ shortId: "FB-1", title: "<https://evil.test|Reset>", url: "https://crumb.test/thread/FB-1", detail: "2 accounts" }] }],
    });
    const body = JSON.stringify(m.blocks);
    expect(body).toContain("&lt;https://evil.test|Reset&gt;");
    expect(body).toContain("<https://crumb.test/thread/FB-1|FB-1>");
    expect(body).toContain("Open the dashboard");
  });
});

describe.skipIf(!reachable && !process.env.CI)("dashboards to Slack (db)", () => {
  const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
  let wsId: string | null = null;
  beforeAll(() => {
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      posts.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
      return Response.json({ ok: true });
    }));
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    if (wsId) await db.delete(workspaces).where(eq(workspaces.id, wsId));
  });

  it("posts once per period without ARR", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `dash-slack-${randomUUID().slice(0, 8)}`, name: "Acme", slackBotToken: "xoxb-test" }).returning();
    wsId = ws!.id;
    const [me] = await db.insert(workspaceUsers).values({ workspaceId: ws!.id, email: "pm@acme.test", name: "PM", initials: "P", role: "admin" }).returning();
    const [acct] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Big Co", arrCents: 50_000_000 }).returning();
    const [who] = await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: acct!.id, email: "a@big.co", name: "A", initials: "A" }).returning();
    await db.insert(items).values({ workspaceId: ws!.id, accountId: acct!.id, submitterId: who!.id, title: "SSO please", body: "", type: "idea", shortId: "FB-1", seq: 1 });
    const [d] = await db.insert(dashboards).values({
      workspaceId: ws!.id, workspaceUserId: me!.id, name: "Weekly loop", query: "", cards: ["kpis"],
      schedule: { freq: "daily", hour: 0, tz: "UTC", recipients: [], slack: { id: "C0123ABCD", name: "product" } },
    }).returning();

    const now = new Date();
    const r = await sendDashboards(now);
    expect(r.posts).toBeGreaterThanOrEqual(1);
    const mine = posts.filter(p => p.url.endsWith("chat.postMessage") && p.body.channel === "C0123ABCD");
    expect(mine).toHaveLength(1);
    const text = JSON.stringify(mine[0]!.body);
    expect(text).toContain("Weekly loop");
    expect(text).toContain("SSO please");
    expect(text).not.toMatch(/\$|ARR/);
    const [after] = await db.select().from(dashboards).where(eq(dashboards.id, d!.id));
    expect(after!.lastSentAt).not.toBeNull();

    await sendDashboards(now);
    expect(posts.filter(p => p.body.channel === "C0123ABCD")).toHaveLength(1);
  });
});
