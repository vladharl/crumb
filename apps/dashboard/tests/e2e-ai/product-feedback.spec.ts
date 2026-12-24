import { execFileSync } from "node:child_process";
import { test, expect } from "@playwright/test";
import { uniqueTag } from "../e2e/helpers/unique";

// Crumb's own widget inside the app: a teammate of one workspace files a
// request that lands in another (CRUMB_FEEDBACK_WORKSPACE), and nothing about
// the page they were on goes with it but its path.
const DB = process.env.DATABASE_URL ?? "postgres://crumb:crumb@localhost:5432/crumb";
const sql = (q: string) => execFileSync("psql", [DB, "-Atc", q]).toString().trim();

test.beforeAll(() => {
  sql("INSERT INTO workspaces (slug, name) VALUES ('feedback-e2e', 'Crumb') ON CONFLICT (slug) DO NOTHING");
});
// The other specs' pages stay without it.
test.afterAll(() => { sql("DELETE FROM workspaces WHERE slug = 'feedback-e2e'"); });

test("a teammate's feedback about Crumb lands in Crumb's workspace, without page data", async ({ page }) => {
  await page.goto("/inbox?q=secret-customer");
  const pill = page.locator("#crumb-widget .launcher");
  await expect(pill).toBeVisible();
  await pill.click();
  // One-key shortcuts of the inbox (j, k, x) stay out of what they type.
  const title = `jkx? ${uniqueTag()}`;
  await page.locator('#crumb-widget input[data-act="title"]').click();
  await page.keyboard.type(title);
  await expect(page.locator('#crumb-widget input[data-act="title"]')).toHaveValue(title);
  const sent = page.waitForRequest(r => r.url().endsWith("/api/v1/items") && r.method() === "POST");
  await page.locator('#crumb-widget [data-act="submit"]').click();
  const req = await sent;
  expect((await req.response())!.ok()).toBe(true);
  const body = req.postDataJSON();
  expect(body.context.page_url).toMatch(/\/inbox$/);
  expect(body.context.page_title).toBeUndefined();
  expect(body.context.referrer).toBeUndefined();
  expect(body.logs).toBeUndefined();

  const row = sql(`SELECT w.slug || '|' || a.name FROM items i JOIN workspaces w ON w.id = i.workspace_id
    JOIN account_users u ON u.id = i.submitter_id JOIN accounts a ON a.id = u.account_id WHERE i.title = '${title}'`);
  expect(row).toMatch(/^feedback-e2e\|.+ \(southbeam\)$/);
});

test("on a phone it opens from the More sheet, with no button over the tab bar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/home");
  await page.waitForFunction(() => (window as unknown as { crumb?: { __mounted?: boolean } }).crumb?.__mounted);
  await expect(page.locator("#crumb-widget .launcher")).toBeHidden();
  await page.locator(".tabbar button", { hasText: "More" }).click();
  await page.getByRole("button", { name: "Send feedback" }).click();
  await expect(page.locator("#crumb-widget .panel")).toBeVisible();
});

test("signed out, the token route answers nobody", async ({ playwright, baseURL }) => {
  const anon = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  expect((await anon.get("/api/feedback-token")).status()).toBe(401);
});
