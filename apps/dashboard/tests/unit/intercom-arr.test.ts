import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, accounts, accountUsers, integrationConnections, workspaces } from "@crumb/db";
import { buildMatchIndex } from "@/lib/account-match";
import { intercomArrByAccount, syncIntercomArr, unescapeHtml } from "@/lib/integrations/feedback/intercom-revenue";

// Intercom's company monthly_spend × 12 fills ARR for the account a company
// matches by website or name, ranked below every other source.

describe("Intercom companies to ARR", () => {
  const index = buildMatchIndex(
    [{ id: "a1", name: "Ben & Jerry's" }, { id: "a2", name: "Globex" }],
    [{ accountId: "a2", email: "sam@globex.io" }],
  );

  it("matches by website or name and sums monthly spend × 12", () => {
    const arr = intercomArrByAccount([
      { name: "Ben &amp; Jerry&#39;s", monthly_spend: 100 },
      { name: "Globex EU", website: "https://globex.io", monthly_spend: 50 },
      { name: "Globex", monthly_spend: 25.5 },
      { name: "Nobody", monthly_spend: 999 },
      { name: "Globex", monthly_spend: null },
    ], index);
    expect(Object.fromEntries(arr)).toEqual({ a1: 120_000, a2: 90_600 });
  });

  it("unescapes the names Intercom HTML-escapes", () => {
    expect(unescapeHtml("A &amp; B &lt;C&gt; &quot;D&quot;")).toBe("A & B <C> \"D\"");
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("Intercom ARR sync", () => {
  const created: string[] = [];
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  afterAll(async () => {
    if (created.length) await db.delete(workspaces).where(inArray(workspaces.id, created));
  });

  it("scrolls every company, fills empty accounts, keeps Stripe ARR, and clears ended spend", async () => {
    vi.stubEnv("CRUMB_TIER", "self_host");
    const [ws] = await db.insert(workspaces).values({ slug: `ic-arr-${randomUUID().slice(0, 8)}`, name: "Intercom ARR test" }).returning();
    created.push(ws!.id);
    await db.insert(integrationConnections).values({ workspaceId: ws!.id, provider: "intercom", accessToken: "ic-token", status: "active" });
    const [empty] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Acme" }).returning();
    const [billed] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Billed", arrCents: 500, arrSource: "stripe" }).returning();
    await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: billed!.id, email: "x@billed.com", name: "x", initials: "X" });

    let spend = 200;
    const calls: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(url);
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer ic-token");
      const page = url.searchParams.get("scroll_param");
      if (!page) return Response.json({ type: "list", data: [{ name: "Acme", monthly_spend: spend }], scroll_param: "p2" });
      if (page === "p2") return Response.json({ type: "list", data: [{ name: "Other", website: "billed.com", monthly_spend: 9999 }], scroll_param: "p3" });
      return Response.json({ type: "list", data: [], scroll_param: "p3" });
    }));

    expect(await syncIntercomArr(ws!)).toEqual({ ok: true, companies: 2, matched: 2, changed: 1 });
    expect(calls.map((u) => u.pathname + (u.searchParams.get("scroll_param") ?? ""))).toEqual(["/companies/scroll", "/companies/scrollp2", "/companies/scrollp3"]);
    const arr = async (id: string) => (await db.select().from(accounts).where(and(eq(accounts.id, id))))[0]!;
    expect(await arr(empty!.id)).toMatchObject({ arrCents: 240_000, arrSource: "intercom" });
    expect(await arr(billed!.id)).toMatchObject({ arrCents: 500, arrSource: "stripe" });

    spend = 0;
    await syncIntercomArr(ws!);
    expect(await arr(empty!.id)).toMatchObject({ arrCents: 0, arrSource: "intercom" });
  });
});
