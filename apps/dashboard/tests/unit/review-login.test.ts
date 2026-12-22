import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db, sessions, workspaces, workspaceUsers } from "@crumb/db";
import { isReviewEmail, reviewSignIn } from "@/lib/review-login";
import { POST } from "@/app/login/review/route";

// React's cache() exists only in the Next server build.
vi.mock("react", async orig => ({ ...(await orig<typeof import("react")>()), cache: <T,>(f: T) => f }));

// The directory reviewers' password sign-in, against Postgres (as mcp-route.test.ts).
const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

const tag = randomUUID().slice(0, 8);
const PASSWORD = "a-long-review-password";
const sha = createHash("sha256").update(PASSWORD).digest("hex");
const email = `reviewer-${tag}@googol.example`;
const configure = (slug: string, who = email) => { process.env.CRUMB_REVIEW_LOGIN = `${slug}:${who}:${sha}`; };
const ids: string[] = [];

async function workspace(slug: string, name: string) {
  const [ws] = await db.insert(workspaces).values({ slug, name }).returning({ id: workspaces.id });
  ids.push(ws!.id);
  await db.insert(workspaceUsers).values([
    { workspaceId: ws!.id, email, name: "Reviewer", initials: "R", role: "pm" },
    { workspaceId: ws!.id, email: `admin-${tag}@googol.example`, name: "Admin", initials: "A", role: "admin" },
  ]);
}

describe.skipIf(!reachable && !process.env.CI)("review sign-in", () => {
  beforeAll(async () => {
    await workspace(`review-${tag}`, "Googol");
    await workspace(`real-${tag}`, "Real team");
  });
  afterEach(() => { delete process.env.CRUMB_REVIEW_LOGIN; });
  afterAll(async () => { await db.delete(workspaces).where(inArray(workspaces.id, ids)); });

  it("is off until it is configured", async () => {
    expect(isReviewEmail(email)).toBe(false);
    expect(await reviewSignIn(email, PASSWORD)).toBeNull();
    process.env.CRUMB_REVIEW_LOGIN = `review-${tag}:${email}:not-a-hash`;
    expect(await reviewSignIn(email, PASSWORD)).toBeNull();
  });

  it("opens only the one sample account, with the right password", async () => {
    configure(`review-${tag}`);
    expect(isReviewEmail(email.toUpperCase())).toBe(true);
    expect(await reviewSignIn(email, "wrong")).toBeNull();
    expect(await reviewSignIn("someone@else.example", PASSWORD)).toBeNull();
    expect(await reviewSignIn(email, PASSWORD)).toMatchObject({ cookieValue: expect.any(String) });
  });

  it("never opens a real workspace or an admin", async () => {
    configure(`real-${tag}`);
    expect(await reviewSignIn(email, PASSWORD)).toBeNull();
    configure(`review-${tag}`, `admin-${tag}@googol.example`);
    expect(await reviewSignIn(`admin-${tag}@googol.example`, PASSWORD)).toBeNull();
  });

  it("sets the session cookie, and refuses a form on another site", async () => {
    configure(`review-${tag}`);
    const post = (password: string, site = "same-origin") => POST(new Request("http://localhost/login/review", {
      method: "POST", headers: { "sec-fetch-site": site }, body: new URLSearchParams({ email, password, next: "/oauth/authorize?x=1" }),
    }));
    const ok = await post(PASSWORD);
    expect(ok.status).toBe(303);
    expect(ok.headers.get("location")).toMatch(/\/oauth\/authorize\?x=1$/);
    expect(ok.headers.get("set-cookie")).toMatch(/^crumb_session=.*HttpOnly/i);
    for (const res of [await post("wrong"), await post(PASSWORD, "cross-site")]) {
      expect(res.headers.get("location")).toMatch(/\/login\?e=password/);
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    expect((await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.workspaceId, ids[0]!))).length).toBeGreaterThan(0);
  });
});
