import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, items, workspaces } from "@crumb/db";
import { sign } from "@/lib/jwt";
import { POST as widgetPost } from "@/app/api/v1/items/route";
import { sentLater } from "@/lib/sent-later";
import { createItemSchema } from "@/lib/validation";

// The mobile SDKs' offline queue resends a report until it hears back. The
// items endpoint answers a resend (same customer, same client_ref) with the
// first item, and keeps the device context and the time it was written.

vi.mock("@/lib/webhooks", () => ({ emitEvent: async () => undefined }));
vi.mock("@/lib/notify/chat", () => ({ notifyWorkspaceChannel: async () => undefined }));
vi.mock("@/lib/vendor-notify", () => ({ notifyNewSubmission: async () => undefined }));
vi.mock("@/lib/ai/cluster", () => ({ clusterConfigured: () => false }));
vi.mock("@/lib/ai/triage", () => ({ triageConfigured: () => false, suggestTriage: async () => null, TRIAGE_MODEL: "test" }));
vi.mock("@/lib/ai/embeddings", () => ({ EMBEDDINGS_MODEL: "t", EMBEDDINGS_DIM: 1024, embeddingsConfigured: () => false, embedText: async () => [] }));

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe("sentLater", () => {
  it("says how much later a queued report arrived", () => {
    const at = "2026-12-21T08:00:00Z";
    expect(sentLater(at, "2026-12-21T08:03:00Z")).toBeNull();
    expect(sentLater(at, "2026-12-21T08:40:00Z")).toBe("Written offline, sent 40 minutes later");
    expect(sentLater(at, "2026-12-21T09:00:00Z")).toBe("Written offline, sent 1 hour later");
    expect(sentLater(at, "2026-12-24T08:00:00Z")).toBe("Written offline, sent 3 days later");
    expect(sentLater(undefined, "2026-12-24T08:00:00Z")).toBeNull();
    expect(sentLater("nonsense", "2026-12-24T08:00:00Z")).toBeNull();
  });

  it("refuses a malformed client_ref and keeps os + written_at", () => {
    const base = { type: "bug", title: "x" };
    expect(createItemSchema.safeParse({ ...base, client_ref: "a b" }).success).toBe(false);
    const ok = createItemSchema.parse({ ...base, client_ref: randomUUID(), context: { os: "iOS 26.1", written_at: "2026-12-21T08:00:00.000Z", platform: "ios" } });
    expect(ok.context).toEqual({ os: "iOS 26.1", written_at: "2026-12-21T08:00:00.000Z", platform: "ios" });
  });
});

describe.skipIf(!reachable && !process.env.CI)("POST /api/v1/items with client_ref", () => {
  let ws: { id: string; slug: string; secret: string } | null = null;
  beforeAll(async () => {
    [ws] = await db.insert(workspaces)
      .values({ slug: `sdk-${randomUUID().slice(0, 8)}`, name: "SDK test", planId: "team", subscriptionStatus: "active" })
      .returning({ id: workspaces.id, slug: workspaces.slug, secret: workspaces.signingSecret });
  });
  afterAll(async () => {
    if (!ws) return;
    await db.delete(items).where(eq(items.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  });

  const post = (sub: string, body: unknown) => {
    const jwt = sign({ iss: ws!.slug, sub, account_name: "Plateful", exp: Math.floor(Date.now() / 1000) + 300 }, ws!.secret);
    return widgetPost(new Request("http://localhost/api/v1/items", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${jwt}` },
      body: JSON.stringify(body),
    }));
  };

  it("answers a resend with the first item", async () => {
    const ref = randomUUID();
    const body = {
      type: "bug", title: "Order screen freezes", client_ref: ref,
      context: { platform: "android", os: "Android 16", device: "Pixel 9", app_version: "3.1.0", written_at: "2026-12-21T06:00:00.000Z" },
    };
    const a = await post("cook@plateful.test", body);
    expect(a.status).toBe(201);
    const first = await a.json();
    const b = await post("cook@plateful.test", body);
    expect(b.status).toBe(200);
    const again = await b.json();
    expect(again).toMatchObject({ short_id: first.short_id, duplicate: true });
    const rows = await db.select({ context: items.context }).from(items).where(eq(items.workspaceId, ws!.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.context).toMatchObject({ client_ref: ref, os: "Android 16", device: "Pixel 9", written_at: "2026-12-21T06:00:00.000Z" });

    // Another customer with the same ref is a different report.
    const c = await post("host@plateful.test", body);
    expect(c.status).toBe(201);
  });
});
