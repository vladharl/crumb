import { test, expect } from "@playwright/test";
import { uniqueTag } from "./helpers/unique";

// A report that starts a fix opens the request at once and follows its steps
// (lib/fix/auto.ts). Fixes are Cloud only, so the two answers are filled in here.
test.use({ storageState: { cookies: [], origins: [] } });

test("the open request follows an automatic fix to Live", async ({ page }) => {
  let step: string | null = "writing";
  await page.route("**/api/v1/items", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const res = await route.fetch();
    return route.fulfill({ response: res, json: { ...(await res.json()), fixing: true } });
  });
  await page.route(/\/api\/v1\/items\/FB-\d+/, async (route) => {
    const res = await route.fetch();
    const data = await res.json();
    return route.fulfill({ response: res, json: { ...data, item: { ...data.item, fix_step: step } } });
  });
  await page.goto("/widget-demo.html");
  await page.waitForFunction(() => !!(window as unknown as { crumb?: { q?: unknown } }).crumb);
  await page.evaluate(() => (window as unknown as { crumb: { open(): void } }).crumb.open());
  const start = page.locator('[data-act="new"]').first();
  const title = page.locator('input[data-act="title"]');
  await expect(start.or(title).first()).toBeVisible();
  if (!(await title.isVisible())) await start.click();
  await title.fill(`Total is wrong ${uniqueTag()}`);
  await page.locator('textarea[data-act="body"]').fill("Two loaves cost the same as one.");
  await page.locator('[data-act="submit"]').click();

  const now = page.locator('.fix-steps [aria-current="step"]');
  await expect(now).toHaveText("Writing a fix");
  step = "shipping";
  await expect(now).toHaveText("Going live", { timeout: 8000 });
  await expect(page.locator(".fix-steps .done")).toHaveCount(2);
  step = "shipped";
  await expect(page.locator(".fix-steps .done")).toHaveCount(4, { timeout: 8000 });
  step = null; // a person has it: nothing left to follow
});
