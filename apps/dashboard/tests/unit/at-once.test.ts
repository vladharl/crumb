import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, accounts, accountUsers, inboundCaptures, items, productAreas, statusEvents, workspaces, workspaceUsers } from "@crumb/db";
import { rolePerms } from "@/lib/permissions";
import { oneAtATime } from "@/lib/one-at-a-time";

// The same thing asked for twice at the same moment (a double click, a resend,
// two tabs) happens once, and one tab doesn't undo another's work.
//
// Against Postgres (DATABASE_URL, migrated). Skipped locally when no database
// answers; CI has one, so there it fails instead.

const h = vi.hoisted(() => ({ session: null as unknown, mails: 0 }));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  emailConfigured: () => true,
  sendStatusChangeNotification: async () => { h.mails++; await new Promise(r => setTimeout(r, 20)); return true; },
}));
vi.mock("@/lib/webhooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/webhooks")>()),
  emitEvent: async () => {},
}));
vi.mock("@/lib/notify/chat", () => ({ notifyWorkspaceChannel: async () => {} }));
vi.mock("@/lib/vendor-notify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/vendor-notify")>()),
  notifyNewSubmission: async () => {},
}));
vi.mock("@/lib/server", () => ({ getActiveSession: async () => h.session }));
vi.mock("next/headers", () => ({ headers: () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { mergeItems, unmergeItem } from "@/app/(app)/thread/[shortId]/actions";
import { createItemFromCapture, dismissCapture } from "@/app/(app)/captures/actions";
import { saveProductMap } from "@/app/(app)/areas/actions";
import { createItemReply, tellPeople, updateItemStatus } from "@/lib/items/mutations";
import { invite } from "@/lib/team/access";
import { TOOLS, type ToolCtx } from "@/lib/mcp/tools";

it("oneAtATime runs one key's work in order, and goes on after a failure", async () => {
  const log: string[] = [];
  const job = (name: string, ms: number, fail = false) => () => new Promise<string>((ok, no) => {
    log.push(`${name} starts`);
    setTimeout(() => { log.push(`${name} ends`); if (fail) no(new Error(name)); else ok(name); }, ms);
  });
  const a = oneAtATime("k", job("a", 20, true)), b = oneAtATime("k", job("b", 0));
  await expect(a).rejects.toThrow("a");
  expect(await b).toBe("b");
  expect(log).toEqual(["a starts", "a ends", "b starts", "b ends"]);
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("twice at once", () => {
  let wsId = "", userId = "", accountId = "", personId = "", seq = 0;
  const actor = () => ({ workspaceId: wsId, actorWorkspaceUserId: userId, role: "admin" as const, perms: rolePerms("admin") });
  const file = async (status = "open") => {
    const shortId = `FB-${++seq}`;
    const [row] = await db.insert(items).values({ workspaceId: wsId, accountId, submitterId: personId, seq, shortId, title: `Export ${seq}`, type: "idea", source: "widget", status }).returning();
    return row!;
  };
  const events = (itemId: string) => db.select().from(statusEvents).where(eq(statusEvents.itemId, itemId));

  beforeAll(async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `at-once-${randomUUID().slice(0, 8)}`, name: "At once", nextItemSeq: 1000 }).returning();
    wsId = ws!.id;
    const [lina] = await db.insert(workspaceUsers).values({ workspaceId: wsId, email: "lina@vendor.test", name: "Lina", initials: "L", role: "admin", isOwner: true }).returning();
    userId = lina!.id;
    h.session = { workspace: ws!, user: { ...lina!, perms: rolePerms("admin") } };
    const [acct] = await db.insert(accounts).values({ workspaceId: wsId, name: "Initech" }).returning();
    accountId = acct!.id;
    const [pat] = await db.insert(accountUsers).values({ workspaceId: wsId, accountId, email: "pat@initech.test", name: "Pat", initials: "P" }).returning();
    personId = pat!.id;
  });
  beforeEach(() => { h.mails = 0; });
  afterAll(async () => {
    if (!wsId) return;
    await db.delete(items).where(eq(items.workspaceId, wsId));
    await db.delete(workspaces).where(eq(workspaces.id, wsId));
  });

  it("a status moves once, with one line of history and one email", async () => {
    const it1 = await file();
    const r = await Promise.all(Array.from({ length: 5 }, () => updateItemStatus(actor(), { itemShortId: it1.shortId, status: "planned" })));
    expect(r.every(x => x.ok)).toBe(true);
    expect(r.filter(x => x.ok && x.emailed)).toHaveLength(1);
    expect(h.mails).toBe(1);
    expect(await events(it1.id)).toHaveLength(1);
  });

  it("two requests merged into each other: one goes in, one stays in the inbox", async () => {
    const a = await file(), b = await file();
    const r = await Promise.all([mergeItems(a.shortId, b.shortId), mergeItems(b.shortId, a.shortId)]);
    expect(r.filter(x => x.ok)).toHaveLength(1);
    expect(r.find(x => !x.ok)).toEqual({ ok: false, error: "target_is_duplicate" });
    const merged = await db.select().from(items).where(and(eq(items.workspaceId, wsId), isNotNull(items.mergedIntoId)));
    expect(merged).toHaveLength(1);

    const back = await Promise.all(Array.from({ length: 4 }, () => unmergeItem(merged[0]!.shortId)));
    expect(back.filter(x => x.ok)).toHaveLength(1);
    expect(await events(merged[0]!.id)).toHaveLength(2); // in, and out again
  });

  it("a captured message becomes one request, and can't be dismissed after", async () => {
    const [cap] = await db.insert(inboundCaptures).values({ workspaceId: wsId, source: "email", body: "We need SSO.", fromEmail: "pat@initech.test" }).returning();
    const input = { captureId: cap!.id, accountName: "Initech", submitterEmail: "pat@initech.test", type: "idea", title: "SSO" };
    const before = await db.$count(items, eq(items.workspaceId, wsId));
    const r = await Promise.all([createItemFromCapture(input), createItemFromCapture(input), dismissCapture(cap!.id)]);
    expect(r.map(x => x.ok)).toEqual([true, false, false]);
    expect(await db.$count(items, eq(items.workspaceId, wsId))).toBe(before + 1);
    expect((await db.select().from(inboundCaptures).where(eq(inboundCaptures.id, cap!.id)))[0]!.status).toBe("accepted");
  });

  it("nobody hears the same news twice", async () => {
    const shipped = await file("shipped");
    const r = await Promise.all([1, 2].map(() => tellPeople(actor(), { itemShortId: shipped.shortId, email: [], byHand: [personId] })));
    expect(r.map(x => x.ok && x.marked)).toEqual([1, 0]);
  });

  it("an invite sent twice says so", async () => {
    const send = () => invite(h.session as never, { email: "new@vendor.test", name: "New", role: "viewer" }, "https://crumb.test");
    const r = await Promise.all([send(), send()]);
    expect(r.some(x => x.ok)).toBe(true);
    expect(await db.$count(workspaceUsers, and(eq(workspaceUsers.workspaceId, wsId), eq(workspaceUsers.email, "new@vendor.test")))).toBe(1);
  });

  it("a reply with a file id that isn't one is refused before it is written", async () => {
    const it1 = await file();
    expect(await createItemReply(actor(), { itemShortId: it1.shortId, body: "Hi", internal: false, attachmentIds: ["nope"] })).toEqual({ ok: false, error: "bad_input" });
  });

  it("the map editor leaves areas it never saw, and removes the ones it had", async () => {
    const [mine, gone, theirs] = [randomUUID(), randomUUID(), randomUUID()];
    const node = (id: string, name: string, position: number) => ({ id, parentId: null, name, position });
    await saveProductMap([node(mine, "Mine", 0), node(gone, "Gone", 1), node(theirs, "Theirs", 2)]);
    expect(await saveProductMap([node(mine, "Renamed", 0)], [mine, gone])).toEqual({ ok: true });
    const names = async () => (await db.select({ name: productAreas.name }).from(productAreas).where(eq(productAreas.workspaceId, wsId))).map(r => r.name).sort();
    expect(await names()).toEqual(["Renamed", "Theirs"]);
    await saveProductMap([node(mine, "Alone", 0)]); // the MCP tool sends the whole map
    expect(await names()).toEqual(["Alone"]);
  });

  it("MCP tools answer odd arguments with words", async () => {
    const call = (name: string, args: Record<string, unknown>) => TOOLS.find(t => t.name === name)!.handler(args, { workspaceId: wsId, actorWorkspaceUserId: userId, scopes: ["read", "write", "admin", "settings"] } as unknown as ToolCtx);
    expect(await call("list_inbox", { filters: null, columns: null })).toBeTruthy();
    await expect(call("list_inbox", { filters: [{}] })).rejects.toThrow("Every filter needs a field.");
    await expect(call("list_inbox", { offset: 1e308 })).rejects.toThrow("offset is too large");
  });
});
