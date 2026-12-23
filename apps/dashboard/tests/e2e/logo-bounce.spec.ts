import { test, expect } from "@playwright/test";

test("the logo bounces on a click at Home, each time, and only there", async ({ page }) => {
  await page.goto("/inbox");
  const logo = page.locator(".side-brand");
  await logo.click();
  await page.waitForURL("**/home");
  await expect(logo.locator(".mark-land")).toHaveCount(0);

  for (let i = 0; i < 2; i++) {
    await logo.click();
    await expect.poll(() => logo.evaluate(el => el.getAnimations({ subtree: true }).filter(a => a.playState === "running").length)).toBeGreaterThan(0);
    await page.waitForTimeout(900);
  }
  await expect(page).toHaveURL(/\/home$/);
});
