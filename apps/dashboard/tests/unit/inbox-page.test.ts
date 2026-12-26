import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  accountUsers, accounts, crmOpportunities, customerNotifications, db, itemOpportunities, items, itemTags, queues, replies, statusEvents, tags, workspaces, workspaceUsers,
} from "@crumb/db";
import { lightRows, loadItems } from "@/app/(app)/inbox/load";
import { inboxColumns } from "@/app/(app)/inbox/columns";
import { inboxFields } from "@/app/(app)/inbox/view-query";
import { askKey, moved, readAsk, viewOf, type Setup, type ViewRow } from "@/app/(app)/inbox/view";
import type { FieldDef } from "@/lib/custom-fields";
import type { InboxRow } from "@/app/(app)/inbox/InboxTable";

// A big inbox is filtered, sorted and counted on the server over light rows,
// a small one in the browser over the full ones. Both must say the same.

let ws = "", me = "", mate = "";
let full: InboxRow[] = [], light: ViewRow[] = [];
const NOW = Date.now();
const at = (h: number) => new Date(NOW - h * 3_600_000);

beforeAll(async () => {
  const slug = `page-${randomUUID().slice(0, 8)}`;
  ws = (await db.insert(workspaces).values({ slug, name: slug }).returning({ id: workspaces.id }))[0]!.id;
  const people = await db.insert(workspaceUsers).values([
    { workspaceId: ws, email: `a@${slug}.test`, name: "Ann", initials: "A", role: "admin" },
    { workspaceId: ws, email: `b@${slug}.test`, name: "Bo", initials: "B", role: "admin" },
  ]).returning({ id: workspaceUsers.id });
  [me, mate] = [people[0]!.id, people[1]!.id];
  const accts = await db.insert(accounts).values([
    { workspaceId: ws, name: "Acme", arrCents: 500_000_00, renewalDate: at(-24 * 20) },
    { workspaceId: ws, name: "Birch", arrCents: 90_000_00, renewalDate: at(24 * 20) },
    { workspaceId: ws, name: "Cedar", arrCents: 0, customValues: { seg: "SMB" } },
  ]).returning({ id: accounts.id });
  const users = await db.insert(accountUsers).values(accts.map((a, i) => ({ workspaceId: ws, accountId: a.id, email: `u${i}@${slug}.test`, name: `U${i}`, initials: "U" }))).returning({ id: accountUsers.id });
  const [team] = await db.insert(queues).values({ workspaceId: ws, name: "Core", replyTargetHours: 4 }).returning({ id: queues.id });
  const [tag] = await db.insert(tags).values({ workspaceId: ws, name: "export" }).returning({ id: tags.id });
  const statuses = ["open", "open", "review", "shipped", "deferred", "open", "declined", "open", "planned", "open", "open", "open"];
  const made = await db.insert(items).values(statuses.map((status, i) => ({
    workspaceId: ws, accountId: accts[i % 3]!.id, submitterId: users[i % 3]!.id, seq: i + 1, shortId: `FB-${i + 1}`, title: `Request ${i}`, body: `body ${i}`,
    type: i % 2 ? "bug" : "idea", status: status as "open", createdAt: at(100 - i * 7), assigneeId: i % 4 === 0 ? me : i % 4 === 1 ? mate : null,
    queueId: i % 5 === 0 ? team!.id : null, replyDueAt: i === 7 ? at(-3) : null, aiSeverity: i === 2 ? "critical" : i === 5 ? "low" : null,
    customValues: (i === 1 ? { size: 3 } : {}) as Record<string, number>, externalProvider: i === 8 ? "linear" : null, externalStatus: i === 8 ? "Done" : null, externalSyncedAt: i === 8 ? at(1) : null,
  }))).returning({ id: items.id });
  const id = (i: number) => made[i]!.id;
  // 10 and 11 were merged into 0 and 9; 9 has a deal too.
  await db.update(items).set({ mergedIntoId: id(0), status: "duplicate" }).where(eq(items.id, id(10)));
  await db.update(items).set({ mergedIntoId: id(9), status: "duplicate" }).where(eq(items.id, id(11)));
  await db.insert(replies).values([
    { itemId: id(0), body: "hi", workspaceUserId: me, createdAt: at(50) },
    { itemId: id(0), body: "still waiting", accountUserId: users[0]!.id, createdAt: at(20) },
    { itemId: id(1), body: "done", workspaceUserId: mate, createdAt: at(10) },
    { itemId: id(5), body: "note", workspaceUserId: mate, internal: true, createdAt: at(5) },
  ]);
  await db.insert(statusEvents).values({ itemId: id(4), toStatus: "deferred", at: at(30) });
  await db.insert(customerNotifications).values({ workspaceId: ws, itemId: id(7), accountUserId: users[1]!.id, kind: "status", toStatus: "open", channel: "email", sentAt: at(2) } as typeof customerNotifications.$inferInsert);
  await db.insert(itemTags).values({ itemId: id(2), tagId: tag!.id });
  const [deal] = await db.insert(crmOpportunities).values({ workspaceId: ws, accountId: accts[0]!.id, provider: "salesforce", externalId: "d1", name: "Deal", amountCents: 70_000_00, stage: "Open", stageKind: "open", closeDate: at(-24 * 9) } as typeof crmOpportunities.$inferInsert).returning({ id: crmOpportunities.id });
  await db.insert(itemOpportunities).values({ workspaceId: ws, itemId: id(9), opportunityId: deal!.id } as typeof itemOpportunities.$inferInsert);
  full = await loadItems(ws);
  light = await lightRows(ws, 24, { arr: true, pipeline: true, customers: true, tags: true, cohorts: true, lines: true, fields: true });
});
afterAll(async () => { await db.delete(workspaces).where(eq(workspaces.id, ws)); });

const SCORING = { name: "RICE", formula: "reach * impact + wait", fields: [], usesRevenue: false };
const SIZE = { id: "size", label: "Size", type: "number", options: [] } as unknown as FieldDef;
const setup = (over: Partial<Setup> = {}): Setup => ({
  columns: inboxColumns({ scoring: SCORING, arrHidden: !!over.arrHidden, pipeline: true, severity: true, tags: true, teams: [], lines: [], accountFields: [], itemFields: [SIZE] }),
  fields: inboxFields({
    people: [{ value: mate, label: "Bo" }], customers: [...new Map(full.map(r => [r.accountId, { value: r.accountId, label: r.accountName }])).values()],
    initiatives: [], lines: [], queues: [], cohorts: [], tags: ["export"], fields: [], lanes: false, pipeline: true, severity: true,
  }),
  scoring: SCORING,
  arrHidden: false, pipelineOn: true, meId: me, people: [{ id: me, name: "Ann" }, { id: mate, name: "Bo" }], ...over,
});
const key = (qs: string, merged = false, saved = false) => askKey(new URLSearchParams(qs), merged, saved);
const f = (...c: unknown[]) => `f=${encodeURIComponent(JSON.stringify({ j: "and", c }))}`;

describe("a page of the inbox", () => {
  it("reads the same rows light as in full", () => {
    expect(light).toHaveLength(12);
    const pick = (r: ViewRow) => {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(light[0]!) as Array<keyof ViewRow>) if (k !== "title" && k !== "searchText") out[k] = r[k] ?? null;
      return out;
    };
    expect(light.map(pick)).toEqual(full.map(pick));
    // The sample holds what the light query computes its own way.
    expect(new Set(light.map(r => r.lastReplySide))).toEqual(new Set([null, "vendor", "customer"]));
    expect(light.some(r => r.reachAccounts > 1) && light.some(r => r.pipeline.pipelineOpenArrCents > 0) && light.some(r => r.pipeline.nextRenewalMs !== null) && light.some(r => r.mergedAccounts)).toBe(true);
  });

  it("shows the same view from either, in every tab, sort and group", () => {
    for (const tab of ["yours", "others", "waiting", "closed", "mine", "all", "eng-done"]) {
      for (const sort of ["newest", "revenue", "pipeline", "score", "arr", "arr&rev=1", "pipeline&rev=1", "reach", "renewal", "cf.size"]) {
        for (const group of ["none", "owner", "customer", "status", "type"]) {
          const ask = readAsk(key(`tab=${tab}&sort=${sort}&group=${group}`, group === "status"));
          const [a, b] = [viewOf(full, setup(), ask, NOW), viewOf(light, setup(), ask, NOW, () => true)];
          expect(b.rows.map(r => r.shortId)).toEqual(a.rows.map(r => r.shortId));
          expect(b.stats).toEqual(a.stats);
        }
      }
    }
  });

  it("counts from the first rows and what changed in them as from all of them", () => {
    const ask = readAsk(key("group=owner"));
    const all = viewOf(full, setup(), ask, NOW);
    const page = all.rows.slice(0, 3);
    const change = <R extends ViewRow>(r: R): R => (r.id === page[1]!.id ? { ...r, status: "shipped" } : r);
    const was = viewOf(page, setup(), ask, NOW, () => true);
    const now = viewOf(page.map(change), setup(), ask, NOW, () => true);
    const want = viewOf(full.map(change), setup(), ask, NOW).stats;
    const got = moved(all.stats, was.stats, now.stats);
    for (const k of new Set([...Object.keys(want), ...Object.keys(got)])) expect([k, got[k] ?? 0]).toEqual([k, want[k] ?? 0]);
  });

  it("keeps the order of the whole view when it orders the first rows again", () => {
    for (const qs of ["", "group=customer", "sort=revenue&tab=all", "tab=all&group=owner", "tab=all&sort=arr&rev=1", "tab=all&sort=cf.size"]) {
      const ask = readAsk(key(qs));
      const all = viewOf(full, setup(), ask, NOW).rows;
      expect(viewOf(all.slice(0, 4), setup(), ask, NOW).rows.map(r => r.id)).toEqual(all.slice(0, 4).map(r => r.id));
    }
  });

  it("doesn't rank or filter by ARR for a role that can't see it", () => {
    const qs = `tab=all&sort=revenue&${f(["arr", "over", 100000])}`;
    const shown = (s: Setup) => viewOf(full, s, readAsk(key(qs)), NOW).rows;
    expect(shown(setup()).every(r => r.accountArrCents > 10_000_000)).toBe(true);
    expect(shown(setup({ arrHidden: true })).map(r => r.id)).toEqual(full.filter(r => !r.mergedIntoId).map(r => r.id));
  });

  it("sorts by a column either way, with nothing in it last", () => {
    const by = (qs: string, s = setup()) => viewOf(full, s, readAsk(key(`tab=all&${qs}`)), NOW).rows;
    const arr = by("sort=arr").map(r => r.arrAtStakeCents), up = by("sort=arr&rev=1").map(r => r.arrAtStakeCents);
    const set = (l: number[]) => l.filter(n => n > 0);
    expect(set(arr)).toEqual([...set(arr)].sort((a, b) => b - a));
    expect(set(up)).toEqual([...set(arr)].reverse());
    expect([arr.at(-1), up.at(-1)]).toEqual([0, 0]);
    expect(by("sort=cf.size")[0]!.shortId).toBe("FB-2");
    // The soonest renewal first.
    const renews = by("sort=renewal").flatMap(r => r.pipeline.nextRenewalMs ?? []);
    expect(renews.length).toBeGreaterThan(1);
    expect(renews).toEqual([...renews].sort((a, b) => a - b));
    // Amounts are no order for a role that can't see them, and a field that is gone is none for anyone.
    const plain = by("").map(r => r.id);
    for (const qs of ["sort=arr", "sort=arr&rev=1", "sort=pipeline"]) expect(by(qs, setup({ arrHidden: true })).map(r => r.id)).toEqual(plain);
    expect(by("sort=cf.gone").map(r => r.id)).toEqual(plain);
  });

  it("asks for the view, the merged ones and a saved view in one key", () => {
    const ask = readAsk(key("q=%20export%20&tab=all&compose=1", true, true));
    expect(ask).toMatchObject({ query: "export", merged: true, saved: true, filters: { tab: "all" } });
    // Picking columns loads nothing.
    expect(key("tab=all&cols=arr")).toBe(key("tab=all"));
    expect(key("tab=all&q=x")).toBe(key("compose=1&q=x&tab=all"));
  });
});
