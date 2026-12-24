import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, accounts, accountUsers, items, replaySessions, sessions, usageEvents, workspaces, workspaceUsers } from "@crumb/db";
import { recordAudit } from "@/lib/audit";
import { sign } from "@/lib/jwt";
import { loadPerson } from "@/lib/person";
import { exportSubject } from "@/lib/privacy/subject";
import { syncCrumbCustomers } from "@/lib/product-customers";
import { resolveCustomer } from "@/lib/public-api";

// What opens when a teammate clicks a person on a customer's page.
const tag = randomUUID().slice(0, 8);
const made: string[] = [];
const workspace = async (s: string) => {
  const [w] = await db.insert(workspaces).values({ slug: `pd-${s}-${tag}`, name: `${s} ${tag}` }).returning();
  made.push(w!.id);
  return w!;
};
const person = async (workspaceId: string, name: string, extra: Partial<typeof accountUsers.$inferInsert> = {}, account: Partial<typeof accounts.$inferInsert> = {}) => {
  const [a] = await db.insert(accounts).values({ workspaceId, name: `${name} Co`, ...account }).returning();
  const [p] = await db.insert(accountUsers).values({ workspaceId, accountId: a!.id, name, email: `${name}-${tag}@t.test`, initials: "PP", ...extra }).returning();
  return p!;
};

describe("a person's details (db)", () => {
  beforeAll(() => {
    vi.stubEnv("CRUMB_TIER", "cloud");
    vi.stubEnv("CRUMB_FEEDBACK_WORKSPACE", `pd-crumb-${tag}`);
  });
  afterAll(async () => { if (made.length) await db.delete(workspaces).where(inArray(workspaces.id, made)); vi.unstubAllEnvs(); });

  it("says when a date was not recorded, and never reads another workspace's person", async () => {
    const ws = await workspace("a"), other = await workspace("b");
    const p = await person(ws.id, "ana");
    expect(await loadPerson(ws, p.id)).toMatchObject({ crumb: null, lastSeenAt: null, lastWroteAt: null, requests: [], replays: [] });
    expect(await loadPerson(other, p.id)).toBeNull();
    const phone = await person(ws.id, "tel", { email: `phone1${tag}@line.invalid`, phone: "+15550001111" });
    expect(await loadPerson(ws, phone.id)).toMatchObject({ email: null, phone: "+15550001111" });
  });

  it("records last seen from the widget, at most every five minutes", async () => {
    const ws = await workspace("w");
    const p = await person(ws.id, "bob");
    const now = Math.floor(Date.now() / 1000);
    const token = sign({ iss: ws.slug, sub: p.email, name: "bob", account_name: "bob Co", iat: now, exp: now + 60 }, ws.signingSecret);
    const load = () => resolveCustomer(new Request("http://x/api/v1/me", { headers: { authorization: `Bearer ${token}` } }));
    const seen = async () => (await db.select({ at: accountUsers.lastSeenAt }).from(accountUsers).where(eq(accountUsers.id, p.id)))[0]!.at?.getTime();

    expect((await load()).ok).toBe(true);
    const first = await seen();
    expect(first).toBeGreaterThan(Date.now() - 60_000);
    await load();
    expect(await seen()).toBe(first);
    await db.update(accountUsers).set({ lastSeenAt: new Date(Date.now() - 6 * 60_000) }).where(eq(accountUsers.id, p.id));
    await load();
    expect(await seen()).toBeGreaterThanOrEqual(first!);
    expect((await exportSubject(ws.id, p.email.toLowerCase())).profiles[0]!.lastSeenAt).toBeInstanceOf(Date);
  });

  it("counts merged requests once and takes product usage as seen, not a time in the future", async () => {
    const ws = await workspace("r");
    const p = await person(ws.id, "cat");
    const base = { workspaceId: ws.id, accountId: p.accountId, submitterId: p.id, type: "bug", body: "x" };
    const at = (d: number) => new Date(Date.UTC(2026, 10, d));
    const [one] = await db.insert(items).values({ ...base, seq: 1, shortId: "FB-1", title: "Main", createdAt: at(1) }).returning();
    await db.insert(items).values([
      { ...base, seq: 2, shortId: "FB-2", title: "Same", status: "duplicate", mergedIntoId: one!.id, createdAt: at(3) },
      { ...base, seq: 3, shortId: "FB-3", title: "Other", createdAt: at(2) },
    ]);
    await db.insert(replaySessions).values([
      { workspaceId: ws.id, sessionToken: `t1${tag}`, itemId: one!.id, accountUserId: p.id, startedAt: at(1), eventCount: 4 },
      { workspaceId: ws.id, sessionToken: `t2${tag}`, itemId: one!.id, accountUserId: p.id, startedAt: at(1), eventCount: 0 },
    ]);
    await db.insert(usageEvents).values([at(5), new Date(Date.now() + 864e5)].map(ts => ({ workspaceId: ws.id, accountId: p.accountId, accountUserId: p.id, name: "open", ts })));
    const d = (await loadPerson(ws, p.id))!;
    expect(d.requests.map(r => r.shortId)).toEqual(["FB-1", "FB-3"]);
    expect(d.replays).toHaveLength(1);
    expect([d.lastSeenAt, d.lastWroteAt]).toEqual([at(5).toISOString(), at(3).toISOString()]);
  });

  it("shows real Crumb dates in Crumb's own workspace and nowhere else", async () => {
    const crumb = await workspace("crumb"), cust = await workspace("cust"), nosy = await workspace("nosy");
    const joined = new Date(Date.UTC(2026, 9, 4));
    const [u] = await db.insert(workspaceUsers).values({ workspaceId: cust.id, email: `dee-${tag}@t.test`, name: "dee", role: "admin", initials: "DD", createdAt: joined }).returning();
    await syncCrumbCustomers(async () => new Map());
    const [p] = await db.select().from(accountUsers).where(eq(accountUsers.email, `dee-${tag}@t.test`));
    expect((await loadPerson(crumb, p!.id))!.crumb).toEqual({ joinedAt: joined.toISOString(), lastSignInAt: null });

    // A sign-in from before the log is known by its session, a later one by the log.
    const old = new Date(Date.UTC(2026, 10, 1));
    await db.insert(sessions).values({ workspaceId: cust.id, workspaceUserId: u!.id, tokenHash: `h${tag}`, expiresAt: old, createdAt: old });
    expect((await loadPerson(crumb, p!.id))!.crumb!.lastSignInAt).toBe(old.toISOString());
    await recordAudit(cust.id, { action: "auth.signed_in", actor: { type: "user", id: u!.id, label: "dee" } });
    expect(Date.parse((await loadPerson(crumb, p!.id))!.crumb!.lastSignInAt!)).toBeGreaterThan(Date.now() - 60_000);

    // The same link, copied into another workspace, gives nothing.
    const spy = await person(nosy.id, "spy", { externalCrmId: u!.id }, { externalCrmProvider: "crumb", externalCrmId: cust.id });
    expect((await loadPerson(nosy, spy.id))!.crumb).toBeNull();
    vi.stubEnv("CRUMB_TIER", "self_host");
    expect((await loadPerson(crumb, p!.id))!.crumb).toBeNull();
    vi.stubEnv("CRUMB_TIER", "cloud");
  });
});
