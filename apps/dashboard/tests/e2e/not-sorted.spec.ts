import { test, expect } from "@playwright/test";
import { psql } from "./helpers/mint";

// Reviews and posts wait in All feedback until someone adds them to a request
// (they then show on it as evidence) or dismisses them.

const WS = `(SELECT id FROM workspaces WHERE slug = 'southbeam')`;

test.beforeEach(() => {
  psql(`DELETE FROM signals WHERE workspace_id = ${WS} AND kind IN ('appstore', 'reddit')`);
  psql(`INSERT INTO signals (workspace_id, kind, external_id, body, rating, platform, app_version, occurred_at) VALUES
    (${WS}, 'appstore', 'e2e-1', 'Crashes when I open a photo', 1, 'ios', '4.2.0', now() - interval '1 hour'),
    (${WS}, 'appstore', 'e2e-2', 'Photos take forever to load', 2, 'ios', '4.2.0', now() - interval '2 hours'),
    (${WS}, 'reddit', 'e2e-3', 'Wish it had a dark theme', NULL, NULL, NULL, now() - interval '3 hours')`);
});
test.afterAll(() => {
  psql(`DELETE FROM signals WHERE workspace_id = ${WS} AND kind IN ('appstore', 'reddit')`);
});

test("a version's reviews go onto a request and show there; a post is dismissed and undone", async ({ page }) => {
  const target = psql(`SELECT short_id FROM items WHERE workspace_id = ${WS} AND status NOT IN ('shipped','declined','duplicate','resolved') ORDER BY created_at DESC LIMIT 1`);
  await page.goto("/signals");
  const card = page.locator("#not-sorted");
  const sort = page.locator("#sort");
  await expect(sort).toContainText(/3 reviews and posts aren't on a request yet/);
  await expect(card).toHaveCount(0);
  await sort.getByRole("button", { name: "Go through them" }).click();
  await expect(card.getByText(/Reviews and posts · 3/)).toBeVisible();
  const ios = card.getByRole("region", { name: "iOS 4.2.0" });
  await expect(ios.getByText("Crashes when I open a photo")).toBeVisible();

  // The whole version onto one request.
  await ios.getByRole("button", { name: "Add all 2 to request" }).click();
  await page.getByRole("option", { name: new RegExp(`^${target} `) }).click();
  await expect(page.getByText(`Added 2 to ${target}.`)).toBeVisible();
  await expect(card.getByText(/Reviews and posts · 1/)).toBeVisible();

  await page.goto(`/thread/${target}`);
  await expect(page.getByText("Reviews and posts · 2")).toBeVisible();
  await expect(page.getByText("Photos take forever to load")).toBeVisible();

  // Dismiss the Reddit post, then undo.
  await page.goto("/signals#sort");
  const reddit = card.getByRole("region", { name: "Reddit" });
  await reddit.getByRole("button", { name: "Dismiss" }).first().click();
  await expect(card).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(card.getByText(/Reviews and posts · 1/)).toBeVisible();
});
