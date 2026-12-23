import { test, expect } from "@playwright/test";
import { viewCounts } from "./helpers/inbox-view";

// "How many customers wait for an answer?" has one number, wherever it shows.
test("the menu, the inbox tile, the inbox view and the customer list agree on who needs a reply", async ({ page }) => {
  await page.goto("/inbox");
  const tile = page.getByRole("button", { name: /^Needs your reply/ }).locator(".kpi-num");
  await expect(tile).toBeVisible();
  const views = await viewCounts(page);
  const n = views["Needs your reply"]!;
  expect(n).toBeGreaterThan(0);
  await expect(tile).toHaveText(String(n));
  await expect(page.locator("aside.side").getByLabel(`${n} need your reply`)).toBeVisible();
  // Home shows its own list and no second number in the menu.
  await expect(page.locator("aside.side .side-item", { hasText: "Home" }).locator(".needs-count")).toHaveCount(0);

  // Home lists the same requests.
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: `Needs your reply · ${n}` })).toBeVisible();

  // A customer's own count is the whole team's.
  await page.goto("/accounts");
  const rows = page.getByText(/\d+ needs? a reply ·/);
  await expect(rows.first()).toBeVisible();
  const each = await rows.allInnerTexts();
  expect(each.reduce((sum, t) => sum + parseInt(t, 10), 0)).toBe(n + views["Needs a colleague's reply"]!);
});
