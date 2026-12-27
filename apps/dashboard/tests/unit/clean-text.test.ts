import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db, accounts, workspaces } from "@crumb/db";
import { cleanJson } from "../../../../packages/db/src/clean-text";

// Text Postgres can't store (NUL, half an emoji in JSON) reaches it as "\uFFFD"
// instead of failing the write, and with it the customer's feedback.

const round = (v: unknown) => JSON.parse(cleanJson(JSON.stringify(v)));

describe("cleanJson", () => {
  it("replaces NUL and halves of an emoji, and nothing else", () => {
    expect(round({ a: "x\0y", b: "cut \ud83d", c: "\udc00 tail" })).toEqual({ a: "x\ufffdy", b: "cut \ufffd", c: "\ufffd tail" });
    const fine = { emoji: "🍪🍪", typed: "\\u0000 and \\ud83d", slash: "\\\\", line: "a\nb\t\"q\"" };
    expect(round(fine)).toEqual(fine);
    expect(round("\\\0")).toBe("\\\ufffd");
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("the database client", () => {
  let wsId = "";
  beforeAll(async () => {
    [{ id: wsId }] = await db.insert(workspaces).values({ slug: `clean-${randomUUID().slice(0, 8)}`, name: "Clean" }).returning({ id: workspaces.id }) as [{ id: string }];
  });
  afterAll(async () => { if (wsId) await db.delete(workspaces).where(eq(workspaces.id, wsId)); });

  it("stores text and JSON that hold them, and still finds other values by lists and dates", async () => {
    const at = new Date("2026-12-01T10:00:00Z");
    const [a] = await db.insert(accounts).values({ workspaceId: wsId, name: "Ini\0tech", success: { gainsight: { healthLabel: "cut \ud83d" } } as never, renewalDate: at }).returning();
    expect(a!.name).toBe("Ini\ufffdtech");
    expect(a!.success).toEqual({ gainsight: { healthLabel: "cut \ufffd" } });
    expect(a!.renewalDate).toEqual(at);
    // The lookup fails to match. It doesn't fail, and it doesn't match "Initech".
    expect(await db.select().from(accounts).where(eq(accounts.name, "Initech\0"))).toEqual([]);
    expect(await db.select({ id: accounts.id }).from(accounts).where(inArray(accounts.id, [a!.id, randomUUID()]))).toEqual([{ id: a!.id }]);
  });
});
