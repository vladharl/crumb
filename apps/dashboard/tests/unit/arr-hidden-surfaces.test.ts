import { withPerms } from "./_perms";
import type { SessionUser } from "@/lib/auth";
import { permsOf } from "@/lib/permissions-db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import React, { type ReactElement } from "react";
import type { OutgoingEmail } from "@/lib/email/provider";

// A role without "See ARR" must not learn it anywhere: no amount, and no order
// that ranks customers by revenue. Each test runs the real code for two PMs,
// one of them with that permission denied. Needs Postgres.

const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/server", () => ({ getActiveSession: async () => session.current }));
vi.mock("@/lib/auth", () => ({ requireSession: async () => session.current, getSession: async () => session.current }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: () => new Headers() }));
const sent = vi.hoisted(() => [] as OutgoingEmail[]);
vi.mock("@/lib/email/stdout", () => ({
  stdoutProvider: { name: "test", send: async (m: OutgoingEmail) => { sent.push(m); return { ok: true as const, providerMessageId: null }; } },
}));

import { db, accounts, accountUsers, apiKeys, customRoles, itemEmbeddings, items, workspaces, workspaceUsers } from "@crumb/db";
import { sendDigests } from "@/lib/vendor-notify";
import { loadNeeds, loadShipped, loadTopAccounts, loadTrend, loadUntold, type Ctx } from "@/lib/insights/data";
import { parseScope } from "@/lib/insights/scope";
import { runAttributeImport } from "@/app/(app)/accounts/import/actions";
import { POST as importRoute } from "@/app/api/v1/accounts/attributes/route";
import { POST as slackEvents } from "@/app/api/integrations/slack/events/route";
import { suggestExternalTicket } from "@/app/(app)/thread/[shortId]/actions";
import { RiskCard } from "@/app/(app)/home/cards";
import { hashKey } from "@/lib/api-keys";

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tag = randomUUID().slice(0, 8);
const TEAM = `T-arr-${tag}`;
const KEYS = { pm: `crumb_sk_pm${tag}`, support: `crumb_sk_su${tag}` };
const vec = Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0));
type Who = "pm" | "support";
const as = {} as Record<Who, SessionUser>;
let ws: typeof workspaces.$inferSelect;
const signIn = (who: Who) => { session.current = { workspace: ws, user: as[who] }; };

const ephemeral: Array<{ user: string; blocks?: unknown }> = [];
const outside = vi.fn(async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("users.info")) {
    const id = new URL(url).searchParams.get("user") as string;
    return Response.json({ ok: true, user: { profile: { email: id === "UPM" ? "pm@arr.test" : "s@arr.test" } } });
  }
  if (url.includes("slack.com")) { ephemeral.push(JSON.parse(String(init?.body))); return Response.json({ ok: true }); }
  if (url.endsWith("/embeddings")) return Response.json({ data: [{ index: 0, embedding: vec }] });
  if (url.endsWith("/chat/completions")) {
    // One reply that every model call here can read.
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      title: "Add CSV export", body: "Export is slow.", labels: [], reason: "clear", confidence: 0.9,
      restatement: "Faster CSV export", size: "S", rationale: "Small change.",
    }) } }] });
  }
  return new Response("{}", { status: 404 });
});

describe.skipIf(!reachable && !process.env.CI)("surfaces that show ARR, for a role that can't see it (db)", () => {
  beforeAll(async () => {
    vi.stubEnv("CRUMB_TIER", "cloud");
    vi.stubEnv("AISTACK_API_KEY", "test-key");
    vi.stubEnv("SLACK_SIGNING_SECRET", "test-slack-signing");
    vi.stubGlobal("fetch", outside);
    vi.stubGlobal("React", React); // the cards' JSX, compiled the classic way here
    [ws] = await db.insert(workspaces).values({
      slug: `arr-s-${tag}`, name: "Arr surfaces", planId: "growth", subscriptionStatus: "active",
      slackTeamId: TEAM, slackBotToken: "xoxb-test", slackBotUserId: "UBOT", linearAccessToken: "lin-test", linearTeamId: "team",
    }).returning() as [typeof ws];
    const [role] = await db.insert(customRoles).values({ workspaceId: ws.id, name: "Support", baseRole: "pm", deny: ["arr.view"] }).returning();
    const [pm, support] = await db.insert(workspaceUsers).values([
      { workspaceId: ws.id, email: "pm@arr.test", name: "PM", initials: "PM", role: "pm" },
      { workspaceId: ws.id, email: "s@arr.test", name: "S", initials: "S", role: "pm", customRoleId: role!.id },
    ]).returning();
    as.pm = withPerms(pm!); as.support = { ...support!, perms: permsOf(support!, role!) };
    for (const who of ["pm", "support"] as const) {
      await db.insert(apiKeys).values({ workspaceId: ws.id, name: who, tokenHash: hashKey(KEYS[who]), prefix: KEYS[who].slice(0, 12), createdByWorkspaceUserId: as[who].id });
    }
    // Alpha pays little and has waited longest; Zeta pays the most.
    const [alpha, zeta] = await db.insert(accounts).values([
      { workspaceId: ws.id, name: "Alpha", arrCents: 1_200_000 }, { workspaceId: ws.id, name: "Zeta", arrCents: 73_700_000 },
    ]).returning();
    const users = await db.insert(accountUsers).values([
      { workspaceId: ws.id, accountId: alpha!.id, email: "a@alpha.test", name: "A", initials: "A" },
      { workspaceId: ws.id, accountId: zeta!.id, email: "z@zeta.test", name: "Z", initials: "Z" },
      // The Slack sizing finds the requester's account by email.
      { workspaceId: ws.id, accountId: zeta!.id, email: "pm@arr.test", name: "PM", initials: "PM" },
      { workspaceId: ws.id, accountId: zeta!.id, email: "s@arr.test", name: "S", initials: "S" },
    ]).returning();
    const days = (n: number) => new Date(Date.now() - n * 86_400_000);
    const [, fb2] = await db.insert(items).values([
      { workspaceId: ws.id, accountId: alpha!.id, submitterId: users[0]!.id, seq: 1, shortId: "FB-1", title: "Dark mode", body: "x", type: "idea", createdAt: days(6) },
      { workspaceId: ws.id, accountId: zeta!.id, submitterId: users[1]!.id, seq: 2, shortId: "FB-2", title: "CSV export", body: "x", type: "idea", createdAt: days(5) },
    ]).returning();
    // The request the Slack sizing finds as similar.
    await db.insert(itemEmbeddings).values({ itemId: fb2!.id, workspaceId: ws.id, embedding: vec, model: "test", dim: 1024 });
  });
  beforeEach(() => { ephemeral.length = 0; sent.length = 0; });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (!ws) return;
    await db.delete(items).where(eq(items.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  });

  it("digest emails: no amounts, and the longest wait first", async () => {
    await sendDigests(Date.now(), eq(workspaceUsers.workspaceId, ws.id));
    const text = (to: string) => sent.find((m) => m.to === to)!.text;
    const firstTwo = (t: string) => [...t.split("New in")[0]!.matchAll(/FB-\d/g)].slice(0, 2).map(String);
    expect(text("pm@arr.test")).toContain("$737k ARR at stake");
    expect(firstTwo(text("pm@arr.test"))).toEqual(["FB-2", "FB-1"]);
    expect(text("s@arr.test")).toContain("Zeta");
    expect(text("s@arr.test")).not.toMatch(/\$|ARR/);
    expect(firstTwo(text("s@arr.test"))).toEqual(["FB-1", "FB-2"]);
  });

  it("ticket drafts: the customer is named, without what they pay", async () => {
    const draft = async (who: Who) => {
      signIn(who);
      const r = await suggestExternalTicket("FB-2", "linear");
      if (!r.ok) throw new Error(r.error);
      return r.body;
    };
    expect(await draft("pm")).toContain("Customer impact: Zeta, $737k ARR. 1 requester.");
    const body = await draft("support");
    expect(body).toContain("Customer impact: Zeta. 1 requester.");
    expect(body).not.toMatch(/\$|ARR/);
  });

  it("Slack request sizing: the requester's account, without its ARR", async () => {
    const mention = async (user: string) => {
      const body = JSON.stringify({ type: "event_callback", team_id: TEAM, event: { type: "app_mention", user, user_team: TEAM, team: TEAM, text: "<@UBOT> export is slow", channel: "C1", ts: user } });
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = `v0=${createHmac("sha256", "test-slack-signing").update(`v0:${ts}:${body}`).digest("hex")}`;
      await slackEvents(new Request("http://x/api/integrations/slack/events", { method: "POST", body, headers: { "content-type": "application/json", "x-slack-request-timestamp": ts, "x-slack-signature": sig } }));
      await vi.waitFor(() => expect(ephemeral.some((p) => p.user === user)).toBe(true), { timeout: 5000 });
      return JSON.stringify(ephemeral.find((p) => p.user === user)!.blocks);
    };
    const pms = await mention("UPM");
    expect(pms).toContain("*Requester:* Zeta ($737k ARR)");
    expect(pms).toContain("(1 account, $737k ARR at stake)");
    const mine = await mention("USUP");
    expect(mine).toContain("*Requester:* Zeta\\n");
    expect(mine).toContain("(1 account)");
    expect(mine).not.toMatch(/\$|ARR/);
  });

  it("account imports: a file that sets ARR is refused, in the app and by API key", async () => {
    const csv = "name,arr\nZeta,1\n";
    const post = (who: Who, body: string) => importRoute(new Request("http://x/api/v1/accounts/attributes?dry_run=1", { method: "POST", body, headers: { authorization: `Bearer ${KEYS[who]}` } }));
    signIn("pm");
    expect(JSON.stringify(await runAttributeImport(csv, { create: false, apply: false }))).toContain("737,000");
    expect(await (await post("pm", csv)).text()).toContain("737,000");

    signIn("support");
    for (const apply of [false, true]) {
      const r = await runAttributeImport(csv, { create: false, apply });
      expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/can't see ARR/) });
      expect(JSON.stringify(r)).not.toContain("737");
    }
    for (const body of [csv, '{"name":"Zeta","arr_cents":73700000}']) {
      const res = await post("support", body);
      expect(res.status).toBe(400);
      expect(await res.text()).not.toContain("737");
    }
    // Nothing was written, and a file without ARR still works.
    const [zeta] = await db.select().from(accounts).where(sql`${accounts.workspaceId} = ${ws.id} and ${accounts.name} = 'Zeta'`);
    expect(Number(zeta!.arrCents)).toBe(73_700_000);
    expect(await runAttributeImport("name,level\nZeta,parent\n", { create: false, apply: false })).toMatchObject({ ok: true, updated: 1 });
  });

  it("Insights and Home lists: the order doesn't rank customers by revenue", async () => {
    const ctx = (hideArr: boolean): Ctx => ({ ws: ws.id, s: parseScope({}), me: as.pm.id, now: new Date(), hideArr });
    const orders = async (hideArr: boolean) => {
      const c = ctx(hideArr);
      const trend = (await loadTrend(c)).buckets.flatMap((b) => b.top.map((t) => t.shortId));
      const card = await RiskCard({ ws: ws.id, q: "Risk", hideArr, ai: false } as Parameters<typeof RiskCard>[0]);
      const html = renderToStaticMarkup(card as ReactElement);
      return {
        accounts: (await loadTopAccounts(c)).map((a) => a.name),
        trend: [...new Set(trend)],
        home: [...html.matchAll(/Alpha|Zeta/g)].map(String),
        homeAmount: html.includes("$737k"),
      };
    };
    expect(await orders(false)).toMatchObject({ accounts: ["Zeta", "Alpha"], home: ["Zeta", "Alpha"], homeAmount: true });
    expect(await orders(true)).toMatchObject({ accounts: ["Alpha", "Zeta"], home: ["Alpha", "Zeta"], homeAmount: false });

    // Shipped lists too, and the ideas list, whose ties used to go by ARR.
    await db.update(items).set({ status: "shipped" }).where(eq(items.workspaceId, ws.id));
    await db.execute(sql`insert into status_events (item_id, to_status, at) select id, 'shipped', now() - (case when short_id = 'FB-1' then interval '1 hour' else interval '2 hours' end) from items where workspace_id = ${ws.id}`);
    expect((await loadUntold(ctx(false))).rows.map((r) => r.shortId)).toEqual(["FB-2", "FB-1"]);
    expect((await loadUntold(ctx(true))).rows.map((r) => r.shortId)).toEqual(["FB-1", "FB-2"]);
    expect((await loadShipped(ctx(false))).list[0]!.shortId).toBe("FB-2");
    await db.update(items).set({ status: "open" }).where(eq(items.workspaceId, ws.id));
    await db.update(items).set({ createdAt: new Date() }).where(sql`${items.workspaceId} = ${ws.id} and ${items.shortId} = 'FB-1'`);
    expect((await loadNeeds(ctx(false))).build[0]!.shortId).toBe("FB-2");
    expect((await loadNeeds(ctx(true))).build[0]!.shortId).toBe("FB-1");
  });
});
