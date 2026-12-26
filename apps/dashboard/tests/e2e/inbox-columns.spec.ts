import { test, expect } from "@playwright/test";

// Display > Columns: the picked columns show, a heading sorts by its column
// both ways, and a saved view keeps them.

test("picks columns, sorts by one and keeps them in a saved view", async ({ page }) => {
  await page.goto("/inbox?tab=all");
  const heads = page.getByRole("columnheader");
  await expect(heads.filter({ hasText: "Owner" })).toBeVisible({ timeout: 10_000 });
  await expect(heads.filter({ hasText: /^ARR$/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Display" }).click();
  await page.getByRole("button", { name: /^Columns/ }).click();
  // Two quick picks both count.
  await page.getByRole("menuitemcheckbox", { name: "ARR", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Owner", exact: true }).click();
  await page.keyboard.press("Escape"); // the choices
  await page.keyboard.press("Escape"); // the panel
  await expect(heads.filter({ hasText: "Owner" })).toHaveCount(0);

  const arr = heads.filter({ hasText: /^ARR$/ });
  const amounts = async () => (await page.locator(".inbox-row .arr-value").allTextContents()).map(t => parseFloat(t.slice(1)) * (t.endsWith("M") ? 1e6 : t.endsWith("k") ? 1e3 : 1));
  await arr.getByRole("button").click();
  await expect(arr).toHaveAttribute("aria-sort", "descending");
  const down = await amounts();
  expect(down.length).toBeGreaterThan(1);
  expect(down).toEqual([...down].sort((a, b) => b - a));
  await arr.getByRole("button").click();
  await expect(arr).toHaveAttribute("aria-sort", "ascending");
  expect(await amounts()).toEqual([...down].reverse());

  const name = `By ARR ${Math.random().toString(36).slice(2, 8)}`;
  await page.getByRole("button", { name: "Save view" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: /^Save/ }).click();
  await expect(page).toHaveURL(/\/inbox\?view=[\w-]+$/);
  await page.reload();
  await expect(arr).toHaveAttribute("aria-sort", "ascending", { timeout: 10_000 });
  await expect(heads.filter({ hasText: "Owner" })).toHaveCount(0);
});
