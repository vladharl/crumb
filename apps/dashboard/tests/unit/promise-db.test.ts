import { rolePerms } from "@/lib/permissions";
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, workspaces, workspaceUsers } from "@crumb/db";
import { createItemReply, setPromise } from "@/lib/items/mutations";
import { loadNeedsYou } from "@/lib/needs-you";

// "I'll write when it's live" waits quietly, comes back under Waiting on you
// when it ships or the day arrives, and goes once the customer is answered.
const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("promises (db)", () => {
  let wsId: string | null = null;
  afterAll(async () => { if (wsId) await db.delete(workspaces).where(eq(workspaces.id, wsId)); });

  it("comes back when due, for the person who made it, and clears on the next reply", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `promise-${randomUUID().slice(0, 8)}`, name: "P" }).returning();
    wsId = ws!.id;
    const mate = async (name: string) => (await db.insert(workspaceUsers).values({ workspaceId: ws!.id, email: `${randomUUID()}@x.test`, name, initials: "X", role: "pm" }).returning())[0]!;
    const [me, other] = [await mate("Me"), await mate("Other")];
    const [a] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Acme" }).returning();
    const [u] = await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: a!.id, email: `${randomUUID()}@x.test`, name: "Ana", initials: "A" }).returning();
    const [it1] = await db.insert(items).values({ workspaceId: ws!.id, accountId: a!.id, submitterId: u!.id, title: "Drafts vanish", body: "", type: "bug", shortId: "FB-1", seq: 1 }).returning();
    const actor = { workspaceId: ws!.id, actorWorkspaceUserId: me.id, role: "pm" as const, perms: rolePerms("pm") };
    const mine = async (user = me) => (await loadNeedsYou(ws!, user)).filter((n) => n.kind === "promise").map((n) => n.sub);

    expect(await createItemReply(actor, { itemShortId: "FB-1", body: "I'll write when it's live.", internal: false, promise: "ship" })).toMatchObject({ ok: true });
    expect(await mine()).toEqual([]);

    // A note, or an answer before it ships, keeps the promise.
    await createItemReply(actor, { itemShortId: "FB-1", body: "note", internal: true });
    await createItemReply(actor, { itemShortId: "FB-1", body: "Still on it.", internal: false });
    await db.update(items).set({ status: "shipped" }).where(eq(items.id, it1!.id));
    expect(await mine()).toEqual(["It's done. You said you'd write to Ana"]);
    expect(await mine(other)).toEqual([]);

    await createItemReply(actor, { itemShortId: "FB-1", body: "It's live.", internal: false });
    expect(await mine()).toEqual([]);

    await setPromise(ws!.id, "FB-1", "2020-01-02", me.id);
    expect(await mine()).toEqual(["You said you'd write to Ana by 2 Jan 2020"]);
    await setPromise(ws!.id, "FB-1", null, me.id);
    expect(await mine()).toEqual([]);
  });
});
