import { rolePerms } from "@/lib/permissions";
import { permsOf } from "@/lib/permissions-db";
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, accounts, accountUsers, customRoles, items, replies, workspaces, workspaceUsers } from "@crumb/db";
import { OUTLOOK_TOOLS, ZENDESK_TOOLS, messageUrl, newAccountName, ticketUrl } from "@/lib/mcp/app-tools";
import { addinId, outlookManifest } from "@/lib/outlook-manifest";
import { V2_ROUTES, matchRoute } from "@/lib/api-v2";

// The Crumb apps for Zendesk and Outlook. Zendesk: a ticket's customer found by email, domain or
// organization; logging a ticket as a new request or adding it to one; ARR
// hidden from a role that can't see it.

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tool = (name: string) => [...ZENDESK_TOOLS, ...OUTLOOK_TOOLS].find(t => t.name === name)!;

describe("zendesk app basics", () => {
  it("serves both tools under /api/v2/zendesk", () => {
    expect(matchRoute("GET", ["zendesk", "requests"])?.route.tool).toBe("zendesk_ticket_requests");
    expect(matchRoute("POST", ["zendesk", "feedback"])?.route.tool).toBe("zendesk_log_feedback");
    expect(V2_ROUTES.filter(r => r.path.startsWith("/zendesk"))).toHaveLength(2);
  });

  it("only takes ticket links on zendesk.com", () => {
    expect(ticketUrl("https://Acme.zendesk.com/agent/tickets/42")).toBe("https://acme.zendesk.com/agent/tickets/42");
    expect(ticketUrl("https://acme.zendesk.com.evil.test/agent/tickets/42")).toBeNull();
    expect(ticketUrl("https://acme.zendesk.com/agent/tickets/42?x")).toBeNull();
  });

  it("names a new account by organization, else company domain", () => {
    expect(newAccountName("ana@harbor.test", "Harbor Foods")).toBe("Harbor Foods");
    expect(newAccountName("ana@harbor.test", null)).toBe("Harbor");
    expect(newAccountName("ana@gmail.com", null)).toBeNull();
  });
});

describe.skipIf(!reachable && !process.env.CI)("zendesk tools", () => {
  const created: string[] = [];
  afterAll(async () => { if (created.length) await db.delete(workspaces).where(inArray(workspaces.id, created)); });

  async function setup() {
    const [ws] = await db.insert(workspaces).values({ slug: `zdapp-${randomUUID().slice(0, 8)}`, name: "ZD app" }).returning();
    created.push(ws!.id);
    const [me] = await db.insert(workspaceUsers).values({ workspaceId: ws!.id, email: "pm@vendor.test", name: "Pam", initials: "P", role: "pm" }).returning();
    const [acme] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Acme", arrCents: 5_000_000 }).returning();
    const [pat] = await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: acme!.id, email: "pat@acme.test", name: "Pat", initials: "P" }).returning();
    await db.insert(items).values({ workspaceId: ws!.id, accountId: acme!.id, submitterId: pat!.id, seq: 9999, shortId: "FB-9999", title: "Bulk export", type: "idea", status: "planned" });
    const ctx = { workspaceId: ws!.id, actorWorkspaceUserId: me!.id, role: "pm", perms: rolePerms("pm"), origin: "https://app.test" } as never;
    return { ws: ws!, ctx };
  }

  it("finds the account by a colleague's domain and lists its requests", async () => {
    const { ctx } = await setup();
    const r = (await tool("zendesk_ticket_requests").handler({ requester_email: "dana@acme.test" }, ctx)) as { account: { name: string; matched: boolean }; requests: Array<Record<string, unknown>> };
    expect(r.account).toEqual({ name: "Acme", matched: true });
    expect(r.requests).toEqual([expect.objectContaining({ short_id: "FB-9999", status_label: "Planned", arr_at_stake_usd: 50000, from_this_ticket: false })]);
    const wsId = (ctx as { workspaceId: string }).workspaceId;
    const [noArr] = await db.insert(customRoles).values({ workspaceId: wsId, name: "Support, no ARR", baseRole: "pm", deny: ["arr.view"] }).returning();
    const hidden = (await tool("zendesk_ticket_requests").handler({ requester_email: "dana@acme.test" }, { ...(ctx as object), perms: permsOf({ role: "pm", isOwner: false, customRoleId: noArr!.id }, noArr!) } as never)) as { requests: Array<{ arr_at_stake_usd: number | null }> };
    expect(hidden.requests[0]!.arr_at_stake_usd).toBeNull();
    const none = await tool("zendesk_ticket_requests").handler({ requester_email: "x@gmail.com", organization: "Nobody Inc" }, ctx);
    expect(none).toEqual({ account: { name: "Nobody Inc", matched: false }, requests: [] });
  });

  it("logs a ticket as a new request, and adds another ticket to it", async () => {
    const { ctx } = await setup();
    const t1 = "https://acme.zendesk.com/agent/tickets/101";
    const a = (await tool("zendesk_log_feedback").handler({
      ticket_url: t1, requester_email: "dana@acme.test", requester_name: "Dana", type: "bug", title: "SSO loop", body: "Loops after Okta",
    }, ctx)) as { short_id: string; added_to_existing: boolean; account: string };
    expect(a).toMatchObject({ added_to_existing: false, account: "Acme" });
    const [it] = await db.select().from(items).where(and(eq(items.shortId, a.short_id), eq(items.workspaceId, (ctx as { workspaceId: string }).workspaceId)));
    expect(it!.source).toBe("zendesk");
    expect(it!.sourceUrl).toBe(t1);

    const t2 = "https://acme.zendesk.com/agent/tickets/202";
    const b = (await tool("zendesk_log_feedback").handler({
      ticket_url: t2, requester_email: "lee@pine.test", organization: "Pine", type: "bug", title: "Login loops", add_to: a.short_id.toLowerCase(),
    }, ctx)) as { short_id: string; added_to_existing: boolean; account: string };
    expect(b).toMatchObject({ short_id: a.short_id, added_to_existing: true, account: "Pine" });
    const notes = await db.select().from(replies).where(eq(replies.itemId, it!.id));
    expect(notes.some(n => n.internal && n.body.includes(t2))).toBe(true);

    const fromPine = (await tool("zendesk_ticket_requests").handler({ requester_email: "lee@pine.test", ticket_url: t2 }, ctx)) as { requests: Array<{ short_id: string; from_this_ticket: boolean; accounts_asking: number }> };
    expect(fromPine.requests).toEqual([expect.objectContaining({ short_id: a.short_id, from_this_ticket: true, accounts_asking: 2 })]);
  });

  it("refuses a viewer, a bad link and an unknown request", async () => {
    const { ctx } = await setup();
    const args = { ticket_url: "https://acme.zendesk.com/agent/tickets/1", requester_email: "x@acme.test", type: "idea", title: "t" };
    await expect(tool("zendesk_log_feedback").handler(args, { ...(ctx as object), role: "viewer", perms: rolePerms("viewer") } as never)).rejects.toThrow("forbidden");
    await expect(tool("zendesk_log_feedback").handler({ ...args, ticket_url: "https://evil.test/x" }, ctx)).rejects.toThrow("bad_ticket_url");
    await expect(tool("zendesk_log_feedback").handler({ ...args, add_to: "FB-404" }, ctx)).rejects.toThrow("not_found");
  });
});

describe("outlook add-in basics", () => {
  const link = "https://outlook.office.com/mail/deeplink/read/AAMkAGI2TG93AAA%3D";
  it("serves both tools under /api/v2/outlook", () => {
    expect(matchRoute("GET", ["outlook", "requests"])?.route.tool).toBe("outlook_sender_requests");
    expect(matchRoute("POST", ["outlook", "feedback"])?.route.tool).toBe("outlook_log_feedback");
  });

  it("only takes Outlook on the web read links, and keeps the id's case", () => {
    expect(messageUrl(link)).toBe(link);
    expect(messageUrl("https://OUTLOOK.LIVE.COM/mail/deeplink/read/AAMkAGI2TG93AAA%3D")).toBe("https://outlook.live.com/mail/deeplink/read/AAMkAGI2TG93AAA%3D");
    expect(messageUrl("https://outlook.office.com.evil.test/mail/deeplink/read/AAMkAGI2TG93AAA")).toBeNull();
    expect(messageUrl("https://outlook.office.com/mail/deeplink/read/AAMk<script>xxxxxxxxx")).toBeNull();
  });

  it("builds a manifest with a stable id per server", () => {
    const m = outlookManifest("https://crumb.example.com");
    expect(addinId("https://crumb.example.com")).toBe(addinId("https://crumb.example.com"));
    expect(addinId("https://crumb.example.com")).not.toBe(addinId("https://other.example.com"));
    expect(addinId("https://a.test")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(m).toContain("<SourceLocation DefaultValue=\"https://crumb.example.com/addins/outlook/taskpane.html\"/>");
    expect(m).toContain("<Permissions>ReadItem</Permissions>");
    expect(outlookManifest("https://x.test/?a=<b>&c")).not.toContain("<b>");
  });
});

describe.skipIf(!reachable && !process.env.CI)("outlook tools", () => {
  const created: string[] = [];
  afterAll(async () => { if (created.length) await db.delete(workspaces).where(inArray(workspaces.id, created)); });

  it("lists the sender's account requests and logs an email as one", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `olapp-${randomUUID().slice(0, 8)}`, name: "OL app" }).returning();
    created.push(ws!.id);
    const [me] = await db.insert(workspaceUsers).values({ workspaceId: ws!.id, email: "pm@vendor.test", name: "Pam", initials: "P", role: "pm" }).returning();
    const [acme] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Acme", arrCents: 2_000_000 }).returning();
    await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: acme!.id, email: "pat@acme.test", name: "Pat", initials: "P" });
    const ctx = { workspaceId: ws!.id, actorWorkspaceUserId: me!.id, role: "pm", perms: rolePerms("pm"), origin: "https://app.test" } as never;
    const link = "https://outlook.office.com/mail/deeplink/read/AAMkAGI2TG93AAA%3D";

    const logged = (await tool("outlook_log_feedback").handler({
      message_url: link, sender_email: "Ana@Acme.test", sender_name: "Ana", type: "idea", title: "CSV export",
    }, ctx)) as { short_id: string; added_to_existing: boolean; account: string };
    expect(logged).toMatchObject({ added_to_existing: false, account: "Acme" });
    const [it] = await db.select().from(items).where(and(eq(items.shortId, logged.short_id), eq(items.workspaceId, ws!.id)));
    expect(it).toMatchObject({ source: "outlook", sourceUrl: link, workspaceId: ws!.id });

    const r = (await tool("outlook_sender_requests").handler({ sender_email: "bo@acme.test", message_url: link }, ctx)) as { account: unknown; requests: Array<Record<string, unknown>> };
    expect(r.account).toEqual({ name: "Acme", matched: true });
    expect(r.requests).toEqual([expect.objectContaining({ short_id: logged.short_id, from_this_email: true, arr_at_stake_usd: 20000 })]);

    await expect(tool("outlook_log_feedback").handler({ message_url: link, sender_email: "me@gmail.com", type: "idea", title: "x" }, ctx)).rejects.toThrow("account_required");
    await expect(tool("outlook_log_feedback").handler({ message_url: "https://evil.test/x", sender_email: "a@acme.test", type: "idea", title: "x" }, ctx)).rejects.toThrow("bad_message_url");
  });
});
