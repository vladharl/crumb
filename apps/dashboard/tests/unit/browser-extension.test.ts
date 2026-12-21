import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, replies, workspaces, workspaceUsers } from "@crumb/db";
import { EXTENSION_TOOLS, pageUrl } from "@/lib/mcp/app-tools";
import { matchRoute } from "@/lib/api-v2";

// The browser extension: any https page as the link, customer by email or
// company, and the zip Crumb serves kept in step with its sources.

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tool = (name: string) => EXTENSION_TOOLS.find(t => t.name === name)!;

describe("browser extension basics", () => {
  it("serves both tools under /api/v2/extension", () => {
    expect(matchRoute("GET", ["extension", "requests"])?.route.tool).toBe("extension_customer_requests");
    expect(matchRoute("POST", ["extension", "feedback"])?.route.tool).toBe("extension_log_feedback");
  });

  it("takes https pages only, without sign-in or #fragment", () => {
    expect(pageUrl("https://app.gong.io/call?id=42#t=90")).toBe("https://app.gong.io/call?id=42");
    expect(pageUrl("http://example.com/x")).toBeNull();
    expect(pageUrl("https://user:pw@example.com/")).toBeNull();
    expect(pageUrl("javascript:alert(1)")).toBeNull();
    expect(pageUrl(`https://x.test/${"a".repeat(2001)}`)).toBeNull();
  });

  it("serves a zip that matches the extension's sources", async () => {
    const pack = await import("../../../../integrations/browser-extension/pack.mjs");
    const served = readFileSync(resolve(__dirname, "../../public/addins/browser/crumb-extension.zip"));
    expect(served.equals(pack.zip()), "run node integrations/browser-extension/pack.mjs").toBe(true);
    const manifest = JSON.parse(readFileSync(resolve(__dirname, "../../../../integrations/browser-extension/manifest.json"), "utf8"));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.host_permissions).toBeUndefined(); // only the one Crumb address, asked for at setup
    expect(pack.files()).toEqual(expect.arrayContaining(["manifest.json", "popup.js", "background.js"]));
  });
});

describe.skipIf(!reachable && !process.env.CI)("browser extension tools", () => {
  const created: string[] = [];
  afterAll(async () => { if (created.length) await db.delete(workspaces).where(inArray(workspaces.id, created)); });

  it("logs a page by company, lists it as from this page, and adds another page to it", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `ext-${randomUUID().slice(0, 8)}`, name: "Ext" }).returning();
    created.push(ws!.id);
    const [me] = await db.insert(workspaceUsers).values({ workspaceId: ws!.id, email: "pm@vendor.test", name: "Pam", initials: "P", role: "pm" }).returning();
    const [acme] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Acme", arrCents: 1_000_000 }).returning();
    await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: acme!.id, email: "pat@acme.test", name: "Pat", initials: "P" });
    const ctx = { workspaceId: ws!.id, actorWorkspaceUserId: me!.id, role: "pm", origin: "https://app.test" } as never;
    const page = "https://www.g2.com/products/crumb/reviews/1";

    const a = (await tool("extension_log_feedback").handler({
      page_url: `${page}#top`, customer_email: "lee@acme.test", type: "idea", title: "Bulk tags", body: "From a G2 review",
    }, ctx)) as { short_id: string; account: string };
    expect(a.account).toBe("Acme");
    const [it] = await db.select().from(items).where(and(eq(items.shortId, a.short_id), eq(items.workspaceId, ws!.id)));
    expect(it).toMatchObject({ source: "extension", sourceUrl: page, workspaceId: ws!.id });

    const r = (await tool("extension_customer_requests").handler({ organization: "Acme", page_url: page }, ctx)) as { requests: Array<Record<string, unknown>> };
    expect(r.requests).toEqual([expect.objectContaining({ short_id: a.short_id, from_this_page: true, arr_at_stake_usd: 10000 })]);

    const b = (await tool("extension_log_feedback").handler({
      page_url: "https://community.example.com/t/99", customer_email: "", organization: "Pine Co", type: "idea", title: "Tags", add_to: a.short_id,
    }, ctx)) as { short_id: string; added_to_existing: boolean; account: string };
    expect(b).toMatchObject({ short_id: a.short_id, added_to_existing: true, account: "Pine Co" });
    const notes = await db.select().from(replies).where(eq(replies.itemId, it!.id));
    expect(notes.some(n => n.internal && n.body.includes("community.example.com/t/99"))).toBe(true);

    await expect(tool("extension_log_feedback").handler({ page_url: "http://x.test/", customer_email: "a@acme.test", type: "idea", title: "x" }, ctx)).rejects.toThrow("bad_page_url");
  });
});
