import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, accounts, crmOpportunities, signals, signalTopics, workspaces } from "@crumb/db";
import { erfc, impactReport, importOutcomes, isSignificant, parseOutcomes, twoProportionP } from "@/lib/signals/impact";

const made: string[] = [];
afterAll(async () => { for (const id of made) await db.delete(workspaces).where(eq(workspaces.id, id)); });

describe("impact math", () => {
  it("matches known erfc and two-proportion values", () => {
    expect(erfc(0)).toBeCloseTo(1, 6);
    expect(erfc(1)).toBeCloseTo(0.1572992, 6);
    expect(erfc(-1)).toBeCloseTo(1.8427008, 6);
    // 40/100 vs 20/100: z = 3.086, two-sided p = 0.00203
    expect(twoProportionP(40, 100, 20, 100)).toBeCloseTo(0.002028, 5);
    expect(twoProportionP(5, 50, 5, 50)).toBeCloseTo(1, 6);
    expect(twoProportionP(0, 0, 3, 10)).toBe(1);
  });

  it("reads CSV outcomes and skips bad rows", () => {
    const p = parseOutcomes("account,email,outcome,date,value\nAcme,,Churned,2026-11-02,\"$12,000\"\n,dana@x.io,converted,2026-11-03,49\nBeta,,maybe,2026-11-04,\n,,churned,2026-11-05,");
    expect(p.rows).toHaveLength(2);
    expect(p.rows[0]).toMatchObject({ account: "Acme", outcome: "churn", valueCents: 1_200_000 });
    expect(p.rows[1]).toMatchObject({ person: "dana@x.io", outcome: "convert", valueCents: 4900 });
    expect(p.skipped).toBe(2);
  });
});

describe("impact report", () => {
  it("finds the topic that travels with churn and leaves noise alone", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `imp-${randomUUID().slice(0, 8)}`, name: "Impact" }).returning();
    made.push(ws!.id);
    const [billing, dark] = await db.insert(signalTopics).values([
      { workspaceId: ws!.id, name: "Billing errors" }, { workspaceId: ws!.id, name: "Dark mode" },
    ]).returning();
    const accs = await db.insert(accounts).values(Array.from({ length: 40 }, (_, i) => ({
      workspaceId: ws!.id, name: `Acct ${i}`, arrCents: 1_000_000,
    }))).returning();
    const D = 86_400_000, now = Date.now();
    // Accounts 0-19 raised billing errors 100 days ago, 20-39 raised dark mode.
    await db.insert(signals).values(accs.map((a, i) => ({
      workspaceId: ws!.id, kind: "api", externalId: `s${i}`, body: `signal ${i}`, accountId: a.id,
      occurredAt: new Date(now - 100 * D), topicId: i < 20 ? billing!.id : dark!.id,
    })));
    // Churn: 9 billing accounts within 90 days (8 uploaded, 1 lost renewal in the CRM), 1 dark mode account.
    const csv = ["account,outcome,date", ...[0, 1, 2, 3, 4, 5, 6, 7].map(i => `Acct ${i},churned,${new Date(now - 40 * D).toISOString().slice(0, 10)}`),
      `Acct 20,churned,${new Date(now - 40 * D).toISOString().slice(0, 10)}`,
      // Before the signal: doesn't count.
      `Acct 21,churned,${new Date(now - 200 * D).toISOString().slice(0, 10)}`].join("\n");
    const p = parseOutcomes(csv);
    expect(await importOutcomes(ws!.id, p.rows)).toEqual({ added: 10, unmatched: 0 });
    // The same upload again adds nothing.
    expect((await importOutcomes(ws!.id, p.rows)).added).toBe(0);
    await db.insert(crmOpportunities).values({
      workspaceId: ws!.id, accountId: accs[8]!.id, provider: "salesforce", externalId: "opp1", name: "Renewal",
      stageKind: "lost", isRenewal: true, amountCents: 900_000, closeDate: new Date(now - 30 * D),
    });

    const r = await impactReport(ws!.id, "churn", 90);
    expect(r.customers).toBe(40);
    expect(r.withOutcome).toBe(10);
    expect(r.outcomes).toEqual({ uploaded: 10, crm: 1 });
    const b = r.rows.find(x => x.name === "Billing errors")!, d = r.rows.find(x => x.name === "Dark mode")!;
    expect(b).toMatchObject({ n: 20, x: 9, baseN: 20, baseX: 1, enough: true, arrCents: 9_000_000 });
    expect(b.p).toBeLessThan(0.01);
    expect(isSignificant(b)).toBe(true);
    expect(r.rows[0]!.name).toBe("Billing errors");
    expect(d).toMatchObject({ n: 20, x: 1, baseX: 9 });

    // Conversion: nothing uploaded, nothing won.
    const c = await impactReport(ws!.id, "convert", 90);
    expect(c.outcomes).toEqual({ uploaded: 0, crm: 0 });
    expect(c.rows.every(x => x.x === 0)).toBe(true);
  });
});
