import { afterEach, describe, expect, it, vi } from "vitest";

const secret = "s".repeat(64);
let found = [{ secret }];
vi.mock("server-only", () => ({}));
vi.mock("@crumb/db", () => ({
  workspaces: { slug: "slug", signingSecret: "signing_secret" },
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => found }) }) }) },
}));

// Self-host here: no customer list, so the name always carries the slug.
vi.mock("@/lib/product-customers", () => ({ customerAccountName: async (_: string, ws: { name: string; slug: string }) => `${ws.name} (${ws.slug})` }));

import { feedbackOn, feedbackToken } from "@/lib/product-feedback";
import { verify } from "@/lib/jwt";
import type { Session } from "@/lib/auth";

const session = (slug: string) => ({
  workspace: { slug, name: "Acme" },
  user: { email: "ana@acme.test", name: "Ana", role: "admin" },
}) as unknown as Session;

describe("Crumb's own feedback widget", () => {
  afterEach(() => { vi.unstubAllEnvs(); found = [{ secret }]; });

  it("is off unless the deployment names a workspace, and off in the demo", async () => {
    vi.stubEnv("CRUMB_FEEDBACK_WORKSPACE", "");
    expect(feedbackOn({ slug: "acme" })).toBe(false);
    expect(await feedbackToken(session("acme"))).toBeNull();
    vi.stubEnv("CRUMB_FEEDBACK_WORKSPACE", "crumb");
    vi.stubEnv("CRUMB_DEMO_WORKSPACE", "googol");
    expect(feedbackOn({ slug: "acme" })).toBe(true);
    expect(await feedbackToken(session("googol"))).toBeNull();
    // Crumb is not its own customer.
    expect(feedbackOn({ slug: "crumb" })).toBe(false);
    expect(await feedbackToken(session("crumb"))).toBeNull();
    found = [];
    expect(await feedbackToken(session("acme"))).toBeNull();
  });

  it("signs the session's own person, with a company no other workspace can share", async () => {
    vi.stubEnv("CRUMB_FEEDBACK_WORKSPACE", "crumb");
    const claims = async (slug: string) => {
      const r = verify((await feedbackToken(session(slug)))!, secret);
      if (!r.ok) throw new Error(r.reason);
      return r.claims;
    };
    const a = await claims("acme");
    expect(a).toMatchObject({ iss: "crumb", sub: "ana@acme.test", name: "Ana", account_name: "Acme (acme)" });
    expect((await claims("acme-2")).account_name).not.toBe(a.account_name);
    // Being admin of your own workspace grants nothing in the feedback one.
    expect(a.role).toBeUndefined();
  });
});
