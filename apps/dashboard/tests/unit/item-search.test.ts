import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import {
  accounts, accountUsers, attachments, db, initiatives, items, itemSearch, itemTags, replies, tags, workspaces, workspaceUsers,
} from "@crumb/db";
import { STATUS_LABELS } from "@crumb/ui";
import { itemsMatching } from "@/lib/search";

// The stored search text (migration 0101) against Postgres: every write that
// changes what a request can be found by must reach it, whoever makes it.
// Skipped locally when no database answers; CI has one.
const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tag = randomUUID().slice(0, 8);

describe.skipIf(!reachable && !process.env.CI)("stored search text", () => {
  let ws = "", other = "", account = "", person = "", mate = "", item = "";

  const find = async (...terms: string[]) =>
    (await db.select({ id: items.id }).from(items).where(itemsMatching(ws, terms))).map((r) => r.id);
  const addItem = async (workspaceId: string, accountId: string, submitterId: string, seq: number, title: string) =>
    (await db.insert(items).values({ workspaceId, accountId, submitterId, seq, shortId: `FB-${seq}`, title, type: "idea" })
      .returning({ id: items.id }))[0].id;

  beforeAll(async () => {
    const made = await db.insert(workspaces).values([
      { slug: `search-a-${tag}`, name: "A" }, { slug: `search-b-${tag}`, name: "B" },
    ]).returning({ id: workspaces.id });
    [ws, other] = made.map((w) => w.id);
    [{ id: account }] = await db.insert(accounts).values({ workspaceId: ws, name: "Northwind" }).returning({ id: accounts.id });
    [{ id: person }] = await db.insert(accountUsers)
      .values({ workspaceId: ws, accountId: account, email: `kim-${tag}@nw.test`, name: "Kim", initials: "K" })
      .returning({ id: accountUsers.id });
    [{ id: mate }] = await db.insert(workspaceUsers)
      .values({ workspaceId: ws, email: `mate-${tag}@crumb.test`, name: "Robin", initials: "R" })
      .returning({ id: workspaceUsers.id });
    item = await addItem(ws, account, person, 1, "Export  to\nCSV");
    const [theirs] = await db.insert(accounts).values({ workspaceId: other, name: "Northwind" }).returning({ id: accounts.id });
    const [them] = await db.insert(accountUsers)
      .values({ workspaceId: other, accountId: theirs.id, email: `kim-${tag}@nw.test`, name: "Kim", initials: "K" })
      .returning({ id: accountUsers.id });
    await addItem(other, theirs.id, them.id, 1, "Export to CSV");
  });
  afterAll(async () => { await db.delete(workspaces).where(inArray(workspaces.id, [ws, other])); });

  it("finds a new request by its own text, account and requester, in its workspace only", async () => {
    for (const terms of [["export to csv"], ["CSV", "EXPORT"], ["northwind"], ["kim"], [`kim-${tag}@nw`], ["fb-1"], ["x"]]) {
      expect(await find(...terms), terms.join("+")).toEqual([item]);
    }
    expect(await find("csv", "missing")).toEqual([]);
  });

  it("reads % _ and \\ as written", async () => {
    expect(await find("%")).toEqual([]);
    expect(await find("e_port")).toEqual([]);
    await db.update(items).set({ body: "Up 50% in C:\\temp_dir" }).where(eq(items.id, item));
    for (const t of ["50% in", "c:\\temp_dir", "p_d"]) expect(await find(t), t).toEqual([item]);
  });

  it("follows the assignee, the roadmap item, tags, replies and files as they come, change and go", async () => {
    const [roadmap] = await db.insert(initiatives).values({ workspaceId: ws, seq: 1, shortId: "IN-1", name: "Reporting" }).returning({ id: initiatives.id });
    await db.update(items).set({ assigneeId: mate, initiativeId: roadmap.id }).where(eq(items.id, item));
    const [label] = await db.insert(tags).values({ workspaceId: ws, name: "finance" }).returning({ id: tags.id });
    await db.insert(itemTags).values({ itemId: item, tagId: label.id });
    const [reply] = await db.insert(replies).values({ itemId: item, body: "Looking at spreadsheets" }).returning({ id: replies.id });
    const [file] = await db.insert(attachments)
      .values({ replyId: reply.id, filename: "ledger.png", contentType: "image/png", sizeBytes: 1, storageKey: tag })
      .returning({ id: attachments.id });
    expect(await find("robin", "reporting", "in-1", "finance", "spreadsheets", "ledger.png")).toEqual([item]);

    await db.update(workspaceUsers).set({ name: "Sasha" }).where(eq(workspaceUsers.id, mate));
    await db.update(initiatives).set({ name: "Dashboards" }).where(eq(initiatives.id, roadmap.id));
    await db.update(tags).set({ name: "money" }).where(eq(tags.id, label.id));
    await db.update(replies).set({ body: "Looking at workbooks" }).where(eq(replies.id, reply.id));
    await db.update(accounts).set({ name: "Southwind" }).where(eq(accounts.id, account));
    await db.update(accountUsers).set({ name: "Lee" }).where(eq(accountUsers.id, person));
    expect(await find("sasha", "dashboards", "money", "workbooks", "southwind", "lee")).toEqual([item]);
    for (const old of ["robin", "reporting", "finance", "spreadsheets", "northwind"]) expect(await find(old), old).toEqual([]);

    await db.delete(attachments).where(eq(attachments.id, file.id));
    expect(await find("ledger")).toEqual([]);
    await db.delete(replies).where(eq(replies.id, reply.id));
    await db.delete(tags).where(eq(tags.id, label.id));
    await db.delete(initiatives).where(eq(initiatives.id, roadmap.id));
    await db.delete(workspaceUsers).where(eq(workspaceUsers.id, mate));
    for (const gone of ["workbooks", "money", "dashboards", "sasha"]) expect(await find(gone), gone).toEqual([]);
  });

  it("finds a status by the word the app shows", async () => {
    for (const [status, label] of Object.entries(STATUS_LABELS)) {
      await db.update(items).set({ status }).where(eq(items.id, item));
      expect(await find(label), label).toEqual([item]);
      expect(await find(status), status).toEqual([item]);
    }
  });

  it("keeps both of two replies saved at the same moment", async () => {
    await Promise.all(["alpha", "bravo", "charlie", "delta"].map((body) => db.transaction(async (tx) => {
      await tx.insert(replies).values({ itemId: item, body: `${body}-${tag}` });
      await tx.execute(sql`select pg_sleep(0.05)`);
      await tx.update(items).set({ updatedAt: new Date(), status: "open" }).where(eq(items.id, item));
    })));
    expect(await find(...["alpha", "bravo", "charlie", "delta"].map((b) => `${b}-${tag}`))).toEqual([item]);
  });

  it("goes with its request, and with its workspace", async () => {
    const second = await addItem(ws, account, person, 2, "Short lived");
    await db.delete(items).where(eq(items.id, second));
    const rows = () => db.select({ id: itemSearch.itemId }).from(itemSearch).where(eq(itemSearch.workspaceId, ws));
    expect(await rows()).toEqual([{ id: item }]);
    // An assigned request with replies and tags: the delete runs the triggers on its way.
    const [m] = await db.insert(workspaceUsers).values({ workspaceId: ws, email: `m2-${tag}@crumb.test`, name: "M", initials: "M" }).returning({ id: workspaceUsers.id });
    const [t] = await db.insert(tags).values({ workspaceId: ws, name: "last" }).returning({ id: tags.id });
    await db.insert(itemTags).values({ itemId: item, tagId: t.id });
    await db.update(items).set({ assigneeId: m.id }).where(eq(items.id, item));
    await db.delete(workspaces).where(eq(workspaces.id, ws));
    expect(await rows()).toEqual([]);
  });
});
