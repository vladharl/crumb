import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, workspaces } from "@crumb/db";

// Past the email service's sending limit every email is refused. Sign-in used
// to say "a link is on its way" all the same, and nobody who runs the server
// heard of it.

const h = vi.hoisted(() => ({ headers: new Headers({ "cf-connecting-ip": "203.0.113.40" }), send: async (_email: string): Promise<void> => {} }));
vi.mock("next/headers", () => ({ headers: () => h.headers }));
vi.mock("@/lib/sso-gate", () => ({ ssoRouteFor: async () => null }));
vi.mock("@/lib/auth", () => ({ issueMagicLink: (email: string) => h.send(email), safeNextPath: () => null }));

const quota = () => new Response('{"name":"daily_quota_exceeded"}', { status: 429, headers: { "retry-after": "3600" } });
const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const slug = `ops-${randomUUID().slice(0, 8)}`;

let health: typeof import("@/lib/email-health");
let email: typeof import("@/lib/email");
let ask: (to: string) => Promise<unknown>;
const answer = (r: () => Response | Promise<Response>) => vi.stubGlobal("fetch", vi.fn(async () => r()));

beforeEach(async () => {
  vi.stubEnv("CRUMB_TIER", "cloud");
  vi.stubEnv("CRUMB_EMAIL_PROVIDER", "resend");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("CRUMB_EMAIL_FROM", "Crumb <crumb@crumb.test>");
  vi.stubEnv("CRUMB_EMAIL_SENDS_PER_SEC", "1000");
  vi.stubEnv("CRUMB_APP_URL", "https://crumb.example.test");
  vi.stubEnv("CRUMB_FEEDBACK_WORKSPACE", "");
  vi.resetModules();
  health = await import("@/lib/email-health");
  health.noteSend({ ok: true, providerMessageId: null }); // the last test's trouble is over
  email = await import("@/lib/email");
  const { requestMagicLink } = await import("@/app/login/actions");
  ask = to => { const f = new FormData(); f.set("email", to); return requestMagicLink(f); };
  // Like issueMagicLink: an address without an account sends nothing.
  h.send = async to => { if (to.startsWith("known")) await email.sendMagicLink({ to, link: "https://crumb.test/l", ttlMinutes: 15 }); };
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("troubleOf", () => {
  it("tells the account's trouble from one bad address", () => {
    const t = (error: string, detail?: string) => health.troubleOf({ ok: false, error, detail });
    expect(health.troubleOf({ ok: true, providerMessageId: null })).toBeNull();
    expect(t("resend_429", '{"name":"daily_quota_exceeded"}')).toBe("limit");
    expect(t("resend_429", '{"name":"monthly_quota_exceeded"}')).toBe("limit");
    expect(t("resend_429", '{"name":"rate_limit_exceeded"}')).toBe("failed");
    expect(t("resend_401")).toBe("failed");
    expect(t("resend_503")).toBe("failed");
    expect(t("unreachable")).toBe("failed");
    expect(t("resend_422")).toBeNull();
    expect(t("smtp_send_failed", "connect ECONNREFUSED 127.0.0.1:587")).toBe("failed");
    expect(t("smtp_send_failed", "Can't send mail - all recipients were rejected: 550 No such user")).toBeNull();
  });
});

describe("sign-in while email is refused", () => {
  const refused = { ok: false, error: expect.stringContaining("can't send email right now") };

  it("says so to everyone, account or not, until an email goes out again", async () => {
    answer(quota);
    expect(await ask("known1@acme.test")).toEqual(refused);
    expect(await ask("stranger@acme.test")).toEqual(refused);
    answer(() => Response.json({ id: "re_1" }));
    expect(await ask("known2@acme.test")).toEqual({ ok: true });
    expect(await ask("stranger2@acme.test")).toEqual({ ok: true });
  });

  it("answers when the email service can't be reached", async () => {
    answer(() => Promise.reject(new Error("fetch failed")));
    expect(await ask("known3@acme.test")).toEqual(refused);
  });

  it("keeps quiet about one refused address, which would say it has an account", async () => {
    answer(() => new Response("{}", { status: 422 }));
    expect(await ask("known4@acme.test")).toEqual({ ok: true });
    expect(health.emailDown()).toBe(false);
  });

  it("forgets a passing failure after ten minutes, a spent limit after a day", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    health.noteSend({ ok: false, error: "resend_503" });
    vi.setSystemTime(Date.now() + 11 * 60_000);
    expect(health.emailDown()).toBe(false);
    health.noteSend({ ok: false, error: "resend_429", detail: "daily_quota_exceeded" });
    vi.setSystemTime(Date.now() + 23 * 3_600_000);
    expect(health.emailDown()).toBe(true);
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    expect(health.emailDown()).toBe(false);
  });
});

describe.skipIf(!reachable && !process.env.CI)("unsentEmails (db)", () => {
  let ops: { id: string; slug: string };
  let other: { id: string; slug: string };
  beforeAll(async () => {
    ops = (await db.insert(workspaces).values({ slug, name: "Ops" }).returning())[0]!;
    other = (await db.insert(workspaces).values({ slug: `${slug}-x`, name: "X" }).returning())[0]!;
  });
  afterAll(async () => { for (const w of [ops, other]) if (w) await db.delete(workspaces).where(eq(workspaces.id, w.id)); });

  it("counts them for the workspace that runs the server, and no other", async () => {
    vi.stubEnv("CRUMB_FEEDBACK_WORKSPACE", slug);
    expect(await health.unsentEmails(ops)).toBeNull();
    answer(quota);
    await ask("known5@acme.test");
    await ask("known6@acme.test");
    await vi.waitFor(async () => expect(await health.unsentEmails(ops)).toMatchObject({ n: 2, why: "limit" }));
    expect(await health.unsentEmails(other)).toBeNull();
    // Still there once email works again: they were never sent.
    answer(() => Response.json({ id: "re_1" }));
    await ask("known7@acme.test");
    expect(await health.unsentEmails(ops)).toMatchObject({ n: 2 });
  });
});
