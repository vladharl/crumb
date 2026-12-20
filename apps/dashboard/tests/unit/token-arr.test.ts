import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, accounts, workspaces } from "@crumb/db";
import { sign, type IdentityClaims } from "@/lib/jwt";
import { resolveCustomer } from "@/lib/public-api";

// The widget token's `arr` claim fills the account's ARR, below anything a
// person, a CRM or Stripe set. Against Postgres; skipped locally without one.

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const created: string[] = [];

describe.skipIf(!reachable && !process.env.CI)("arr claim in the widget token", () => {
  afterAll(async () => {
    if (created.length) await db.delete(workspaces).where(inArray(workspaces.id, created));
  });

  async function setup() {
    const tag = randomUUID().slice(0, 8);
    const [ws] = await db.insert(workspaces).values({ slug: `token-arr-${tag}`, name: "Token ARR test" })
      .returning({ id: workspaces.id, slug: workspaces.slug, secret: workspaces.signingSecret });
    created.push(ws!.id);
    const load = (account: string, extra: Partial<IdentityClaims> & Record<string, unknown>) => {
      const now = Math.floor(Date.now() / 1000);
      const token = sign({ iss: ws!.slug, sub: `pat@${tag}.test`, account_name: account, iat: now, exp: now + 600, ...extra } as IdentityClaims, ws!.secret);
      return resolveCustomer(new Request("http://localhost/api/v1/me", { headers: { authorization: `Bearer ${token}` } }));
    };
    const account = async (name: string) =>
      (await db.select().from(accounts).where(and(eq(accounts.workspaceId, ws!.id), eq(accounts.name, name))))[0]!;
    return { ws: ws!, load, account };
  }

  it("sets ARR on first load and follows later changes", async () => {
    const { load, account } = await setup();
    expect((await load("Initech", { arr: 24000 })).ok).toBe(true);
    expect(await account("Initech")).toMatchObject({ arrCents: 2_400_000, arrSource: "token" });
    await load("Initech", { arr: 30000.5 });
    expect(await account("Initech")).toMatchObject({ arrCents: 3_000_050, arrSource: "token" });
  });

  it("never overwrites ARR a person, a CRM or Stripe set, and ignores bad values", async () => {
    const { ws, load, account } = await setup();
    await db.insert(accounts).values([
      { workspaceId: ws.id, name: "Typed", arrCents: 100, arrSource: "manual" },
      { workspaceId: ws.id, name: "Billed", arrCents: 200, arrSource: "stripe" },
      { workspaceId: ws.id, name: "Plain" },
    ]);
    await load("Typed", { arr: 999 });
    await load("Billed", { arr: 999 });
    await load("Plain", { arr: "999" as unknown as number });
    await load("Plain", { arr: -5 });
    expect(await account("Typed")).toMatchObject({ arrCents: 100, arrSource: "manual" });
    expect(await account("Billed")).toMatchObject({ arrCents: 200, arrSource: "stripe" });
    expect(await account("Plain")).toMatchObject({ arrCents: 0, arrSource: "manual" });
  });
});
