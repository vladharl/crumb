import { test, expect, type Page } from "@playwright/test";
import { pickView } from "./helpers/inbox-view";
import { mintMagicLink, psql } from "./helpers/mint";

// A workspace with more requests than one load sends (SEND_ALL in inbox/load.ts)
// gets a page at a time, and the server answers each view, filter and search.

test.use({ storageState: { cookies: [], origins: [] } }); // signs in as its own admin

const tag = Date.now();
const SLUG = `e2e-big-${tag}`;
const EMAIL = `big+${tag}@example.com`;
const N = 400;

test.beforeAll(() => {
  psql(`WITH w AS (INSERT INTO workspaces (slug, name) VALUES ('${SLUG}', 'E2E Big ${tag}') RETURNING id),
      u AS (INSERT INTO workspace_users (workspace_id, email, name, role, initials, guide_completed_at)
        SELECT id, '${EMAIL}', 'Big Admin', 'admin', 'BA', now() FROM w),
      a AS (INSERT INTO accounts (workspace_id, name) SELECT id, 'Big Co' FROM w RETURNING id, workspace_id),
      p AS (INSERT INTO account_users (workspace_id, account_id, email, name, initials) SELECT workspace_id, id, 'maya@big.test', 'Maya', 'M' FROM a RETURNING id, account_id, workspace_id)
    INSERT INTO items (workspace_id, account_id, submitter_id, seq, short_id, title, type, status, created_at)
      SELECT p.workspace_id, p.account_id, p.id, n, 'FB-' || n, CASE WHEN n % 40 = 0 THEN 'Calendar sync ' ELSE 'Request ' END || n, 'idea', 'open', now() - n * interval '1 minute'
      FROM p, generate_series(1, ${N}) n`);
});
test.afterAll(() => { psql(`DELETE FROM workspaces WHERE slug = '${SLUG}'`); });

const showing = (page: Page, text: string) => expect(page.locator("#main").getByText(/^Showing \d/)).toHaveText(text, { timeout: 10_000 });
const rows = (page: Page) => page.locator(".inbox-row");

test("a big inbox loads by the page, searches everything and keeps its counts right", async ({ page }) => {
  await page.goto(mintMagicLink(EMAIL));
  await page.getByRole("button", { name: "Continue to Crumb" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await page.goto("/inbox?tab=all");
  await showing(page, `Showing ${N} of ${N}`);
  expect(await rows(page).count()).toBeLessThan(N);

  // The search reaches requests that aren't on the page, typos too.
  const search = page.getByRole("textbox", { name: /^Search feedback/ });
  await search.fill("calendar sync");
  await showing(page, "Showing 10 of 10");
  await search.fill("calednar");
  await showing(page, "Showing 10 of 10");
  await expect(rows(page)).toHaveCount(10);

  // Another view of the same search.
  await pickView(page, "To answer");
  await expect(page.getByRole("button", { name: "Inbox view: To answer", exact: true })).toBeVisible();
  await expect(rows(page)).toHaveCount(10);

  // Selecting the whole view takes the requests beyond the page along.
  await search.fill("");
  await showing(page, `Showing ${N} of ${N}`);
  await page.getByRole("checkbox", { name: "Select all on this page" }).check();
  await page.getByRole("button", { name: `Select all ${N}` }).click();
  await expect(page.getByText(`${N} selected`)).toBeVisible();
  await page.getByRole("button", { name: "Clear", exact: true }).click();

  await page.locator('.inbox-row a[href="/thread/FB-400"]').first().waitFor();
  await rows(page).first().getByRole("checkbox").check();
  await page.getByRole("button", { name: "Assign to" }).click();
  await page.getByRole("option", { name: /^Big Admin/ }).click();
  await expect(page.getByText("Yours · 1", { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(`Nobody's yet · ${N - 1}`, { exact: true })).toBeVisible();
});

test("the rows need a session", async ({ request }) => {
  expect((await request.get("/inbox/rows")).status()).toBe(401);
});
