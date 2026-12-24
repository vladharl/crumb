import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { OutgoingEmail } from "@/lib/email/provider";

const sent = vi.hoisted(() => [] as OutgoingEmail[]);
vi.mock("@/lib/email/stdout", () => ({
  stdoutProvider: { name: "test", send: async (m: OutgoingEmail) => { sent.push(m); return { ok: true as const, providerMessageId: null }; } },
}));

import { db, accounts, accountUsers, items, statusEvents, customerNotifications, workspaces } from "@crumb/db";
import { isAccountDigestDue, sendAccountDigests } from "@/lib/account-digest";

describe("isAccountDigestDue", () => {
  const now = Date.parse("2026-12-14T09:00:00Z");
  const ago = (d: number) => new Date(now - d * 86_400_000);
  it("waits about a period between digests", () => {
    expect(isAccountDigestDue(null, "weekly", now)).toBe(true);
    expect(isAccountDigestDue(ago(5), "weekly", now)).toBe(false);
    expect(isAccountDigestDue(ago(6.5), "weekly", now)).toBe(true);
    expect(isAccountDigestDue(ago(20), "monthly", now)).toBe(false);
  });
});

describe("sendAccountDigests", () => {
  let ws = "";
  const acct: Record<string, string> = {};
  const now = Date.now();
  beforeAll(async () => {
    const [w] = await db.insert(workspaces).values({ slug: `acct-digest-${randomUUID().slice(0, 8)}`, name: "Digest Co", accountDigest: "weekly" }).returning({ id: workspaces.id });
    ws = w!.id;
    for (const name of ["Quiet", "Heard", "Empty"]) {
      const [a] = await db.insert(accounts).values({ workspaceId: ws, name }).returning({ id: accounts.id });
      acct[name] = a!.id;
    }
    const people = await db.insert(accountUsers).values([
      { workspaceId: ws, accountId: acct.Quiet!, email: "q@quiet.test", name: "Q", initials: "Q" },
      { workspaceId: ws, accountId: acct.Quiet!, email: "muted@quiet.test", name: "M", initials: "M", notifyStatus: false },
      { workspaceId: ws, accountId: acct.Heard!, email: "h@heard.test", name: "H", initials: "H" },
      { workspaceId: ws, accountId: acct.Empty!, email: "e@empty.test", name: "E", initials: "E" },
    ]).returning({ id: accountUsers.id, email: accountUsers.email });
    const pid = (e: string) => people.find(p => p.email === e)!.id;
    let seq = 1;
    const item = async (account: string, by: string, title: string, status: string, source: string | null = "widget") => {
      const [i] = await db.insert(items).values({ workspaceId: ws, accountId: acct[account]!, submitterId: pid(by), seq, shortId: `FB-${seq++}`, title, body: "", type: "idea", status, source }).returning({ id: items.id });
      return i!.id;
    };
    const shipped = await item("Quiet", "q@quiet.test", "Dark mode", "shipped");
    await db.insert(statusEvents).values({ itemId: shipped, fromStatus: "planned", toStatus: "shipped", at: new Date(now - 2 * 86_400_000) });
    await item("Quiet", "muted@quiet.test", "SSO", "planned");
    await item("Quiet", "q@quiet.test", "From a Gong call", "planned", "gong");
    const heard = await item("Heard", "h@heard.test", "CSV export", "progress");
    await db.insert(customerNotifications).values({ itemId: heard, accountUserId: pid("h@heard.test"), kind: "status", toStatus: "progress" });
    await item("Empty", "e@empty.test", "Old idea", "open");
  });
  afterAll(async () => {
    if (!ws) return;
    await db.delete(items).where(eq(items.workspaceId, ws));
    await db.delete(workspaces).where(eq(workspaces.id, ws));
  });

  it("sends to accounts with news, once a period, never to muted people", async () => {
    sent.splice(0);
    const r = await sendAccountDigests(now);
    expect(sent.map(m => m.to)).toEqual(["q@quiet.test"]);
    expect(sent[0]!.subject).toBe("1 of Quiet's requests shipped this week");
    expect(sent[0]!.text).toContain("- Dark mode");
    expect(sent[0]!.text).toContain("- SSO");
    expect(sent[0]!.text).not.toContain("Gong");
    expect(r.sent).toBe(1);
    sent.splice(0);
    await sendAccountDigests(now + 3_600_000);
    expect(sent).toHaveLength(0);
  });

  it("without news-only, an account with no status change still gets one", async () => {
    await db.update(workspaces).set({ accountDigestNewsOnly: false }).where(eq(workspaces.id, ws));
    sent.splice(0);
    await sendAccountDigests(now + 7_200_000);
    expect(sent.map(m => m.to)).toEqual(["h@heard.test"]);
  });

  it("gives a request merged into another customer's that one's news, once, under its own title", async () => {
    await db.update(workspaces).set({ accountDigestNewsOnly: true }).where(eq(workspaces.id, ws));
    const [a] = await db.insert(accounts).values({ workspaceId: ws, name: "Merged" }).returning();
    const [p] = await db.insert(accountUsers).values({ workspaceId: ws, accountId: a!.id, email: "m@merged.test", name: "M", initials: "M" }).returning();
    const [dark] = await db.select({ id: items.id }).from(items).where(and(eq(items.workspaceId, ws), eq(items.title, "Dark mode")));
    await db.insert(items).values(["Night theme", "Black background"].map((title, n) => ({
      workspaceId: ws, accountId: a!.id, submitterId: p!.id, seq: 90 + n, shortId: `FB-${90 + n}`, title, body: "", type: "idea" as const, status: "duplicate" as const, source: "widget", mergedIntoId: dark!.id,
    })));
    sent.splice(0);
    await sendAccountDigests(now + 7_200_000);
    const mail = sent.find(m => m.to === "m@merged.test");
    expect(mail?.subject).toBe("1 of Merged's requests shipped this week");
    expect(mail!.text).not.toContain("Dark mode");
  });
});
