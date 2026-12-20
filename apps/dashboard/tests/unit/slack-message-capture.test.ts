import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, accounts, accountUsers, inboundCaptures, workspaces, workspaceUsers } from "@crumb/db";
import { POST as slackEvents } from "@/app/api/integrations/slack/events/route";
import { POST as slackInteractivity } from "@/app/api/integrations/slack/interactivity/route";
import { plainText, provenance, titleFrom } from "@/lib/slack/message-capture";

// "Log to Crumb" from a Slack message: the message shortcut opens the /crumb
// form filled from the message, and a :crumb: reaction files a capture. Both
// keep the permalink, author and channel, work in Slack Connect channels, and
// are for this workspace's teammates only.

const { composeItem } = vi.hoisted(() => ({
  composeItem: vi.fn(async (_input: Record<string, unknown>) => ({ ok: true as const })),
}));
vi.mock("@/lib/compose", () => ({ composeItem }));

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const SIGNING_SECRET = "test-slack-signing";
const tag = randomUUID().slice(0, 8);
const TEAM = `T-msg-${tag}`;
const CUSTOMER_TEAM = `T-cust-${tag}`;
const created: string[] = [];

function fromSlack(path: string, body: string, contentType: string): Request {
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = `v0=${createHmac("sha256", SIGNING_SECRET).update(`v0:${ts}:${body}`).digest("hex")}`;
  return new Request(`http://0.0.0.0:3000/api/integrations/slack/${path}`, {
    method: "POST",
    headers: { "content-type": contentType, "x-slack-request-timestamp": ts, "x-slack-signature": sig },
    body,
  });
}

// Slack users: the teammate, a stranger in the installing team, and the
// customer from another org (Slack Connect).
const users: Record<string, { team_id: string; email: string; real_name: string }> = {
  UKAI: { team_id: TEAM, email: "kai@vendor.test", real_name: "Kai" },
  USAM: { team_id: TEAM, email: "sam@vendor.test", real_name: "Sam" },
  UCUST: { team_id: CUSTOMER_TEAM, email: "dana@globex.test", real_name: "Dana Reyes" },
};
const MESSAGE = { ts: "1700.1", user: "UCUST", text: "Exports time out on our biggest region <@UKAI>\nWe run them every Friday &amp; they fail." };
const views: Array<Record<string, unknown>> = [];
const ephemeral: Array<{ user: string; text: string }> = [];
const slackApi = vi.fn(async (input: unknown, init?: RequestInit) => {
  const url = new URL(String(input));
  const q = url.searchParams;
  switch (url.pathname) {
    case "/api/users.info": {
      const u = users[q.get("user") ?? ""];
      return Response.json(u ? { ok: true, user: { team_id: u.team_id, real_name: u.real_name, profile: { email: u.email, real_name: u.real_name } } } : { ok: false });
    }
    case "/api/chat.getPermalink":
      return Response.json({ ok: true, permalink: `https://acme.slack.com/archives/${q.get("channel")}/p17001` });
    case "/api/conversations.info":
      return Response.json({ ok: true, channel: { name: "globex-shared", is_ext_shared: true } });
    case "/api/conversations.replies":
      return Response.json({ ok: true, messages: [MESSAGE] });
    case "/api/views.open":
      views.push(JSON.parse(String(init?.body)).view);
      return Response.json({ ok: true });
    case "/api/chat.postEphemeral":
      ephemeral.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
  }
  throw new Error(`unexpected fetch: ${url}`);
});

describe("Slack message text helpers", () => {
  it("turns Slack markup into plain text and a short title", () => {
    expect(plainText(MESSAGE.text)).toBe("Exports time out on our biggest region @someone\nWe run them every Friday & they fail.");
    expect(titleFrom(MESSAGE.text)).toBe("Exports time out on our biggest region @someone");
    expect(titleFrom("x ".repeat(80)).length).toBeLessThanOrEqual(91);
    expect(titleFrom("Our weekly XLSX export of the funnel times out for the EMEA region. Finance needs it every Monday."))
      .toBe("Our weekly XLSX export of the funnel times out for the EMEA region.");
    expect(provenance({ channel: "globex-shared", authorName: "Dana", permalink: "https://a.slack.com/x", external: true }))
      .toBe("From #globex-shared (Slack Connect) by Dana: https://a.slack.com/x");
  });
});

describe.skipIf(!reachable && !process.env.CI)("Log a Slack message to Crumb", () => {
  let ws = "";
  let globex = "";
  beforeAll(async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", SIGNING_SECRET);
    vi.stubEnv("CRUMB_TIER", "self_host");
    vi.stubGlobal("fetch", slackApi);
    const [w] = await db.insert(workspaces)
      .values({ slug: `slack-msg-${tag}`, name: "Slack message test", slackTeamId: TEAM, slackBotToken: "xoxb-test", slackBotUserId: "UBOT" })
      .returning({ id: workspaces.id });
    ws = w.id;
    created.push(ws);
    await db.insert(workspaceUsers).values({ workspaceId: ws, email: "kai@vendor.test", name: "Kai", initials: "K" });
    const [g] = await db.insert(accounts).values({ workspaceId: ws, name: "Globex" }).returning({ id: accounts.id });
    globex = g.id;
    await db.insert(accountUsers).values({ workspaceId: ws, accountId: globex, email: "dana@globex.test", name: "Dana", initials: "D" });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    if (created.length) await db.delete(workspaces).where(inArray(workspaces.id, created));
  });

  const shortcut = (user: string) => slackInteractivity(fromSlack("interactivity", `payload=${encodeURIComponent(JSON.stringify({
    type: "message_action", callback_id: "crumb_log_message", trigger_id: `t-${user}`,
    team: { id: TEAM }, user: { id: user, team_id: TEAM }, channel: { id: "C9", name: "globex-shared" }, message: MESSAGE,
  }))}`, "application/x-www-form-urlencoded"));

  it("the shortcut opens the form filled from the message, for teammates only", async () => {
    await shortcut("USAM");
    expect(JSON.stringify(views.at(-1))).toContain("Only teammates");
    await shortcut("UKAI");
    const view = views.at(-1)! as { callback_id: string; private_metadata: string };
    const s = JSON.stringify(view);
    expect(view.callback_id).toBe("crumb_capture_message");
    expect(s).toContain("Exports time out on our biggest region");
    expect(s).toContain("dana@globex.test");
    expect(s).toContain(globex); // the author's own account, preselected
    expect(JSON.parse(view.private_metadata)).toEqual({
      permalink: "https://acme.slack.com/archives/C9/p17001", channel: "globex-shared", author: "Dana Reyes", external: true,
    });

    // Submitting keeps the permalink as the item's source and says where it came from.
    const r = await slackInteractivity(fromSlack("interactivity", `payload=${encodeURIComponent(JSON.stringify({
      type: "view_submission", team: { id: TEAM }, user: { id: "UKAI", username: "kai", team_id: TEAM },
      view: { callback_id: "crumb_capture_message", private_metadata: view.private_metadata,
        state: { values: { account: { v: { value: "Globex" } }, title: { v: { value: "Exports time out" } }, body: { v: { value: "Every Friday." } } } } },
    }))}`, "application/x-www-form-urlencoded"));
    expect(await r.json()).toEqual({ response_action: "clear" });
    expect(composeItem).toHaveBeenCalledWith(expect.objectContaining({
      sourceUrl: "https://acme.slack.com/archives/C9/p17001",
      body: "Every Friday.\n\nFrom #globex-shared (Slack Connect) by Dana Reyes: https://acme.slack.com/archives/C9/p17001",
    }));
  });

  it("a :crumb: reaction files the message once, and only a teammate's reaction does", async () => {
    const react = (user: string, reaction = "crumb") => slackEvents(fromSlack("events", JSON.stringify({
      type: "event_callback", team_id: TEAM,
      event: { type: "reaction_added", user, reaction, item: { type: "message", channel: "C9", ts: MESSAGE.ts }, item_user: "UCUST" },
    }), "application/json"));
    const captures = () => db.select().from(inboundCaptures).where(and(eq(inboundCaptures.workspaceId, ws), eq(inboundCaptures.source, "slack")));

    await react("UCUST");           // the customer's own reaction
    await react("UKAI", "thumbsup"); // another emoji
    await new Promise(r => setTimeout(r, 300));
    expect(await captures()).toHaveLength(0);

    await react("UKAI");
    await vi.waitFor(async () => expect(await captures()).toHaveLength(1), { timeout: 5000 });
    const [c] = await captures();
    expect(c).toMatchObject({ fromEmail: "dana@globex.test", fromName: "Dana Reyes", externalId: `C9:${MESSAGE.ts}`, status: "pending" });
    expect(c.body).toContain("From #globex-shared (Slack Connect) by Dana Reyes: https://acme.slack.com/archives/C9/p17001");
    await vi.waitFor(() => expect(ephemeral.at(-1)).toMatchObject({ user: "UKAI", text: expect.stringMatching(/^Logged to Crumb/) }));

    await react("UKAI");
    await vi.waitFor(() => expect(ephemeral.at(-1)?.text).toBe("This message is already in Crumb."));
    expect(await captures()).toHaveLength(1);
  });
});
