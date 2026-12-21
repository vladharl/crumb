import { test, expect } from "@playwright/test";

// Every way feedback comes in sits on one page; Integrations keeps the tools
// Crumb works with after that.
test("Sources holds chat tools, support tools and app stores; Integrations holds the rest", async ({ page }) => {
  await page.goto("/settings/sources");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sources");
  for (const tile of ["Your site and app", "Chat, support and email", "Reviews and posts"]) {
    await expect(page.getByRole("heading", { name: tile }).first()).toBeVisible();
  }
  await expect(page.locator("#slack")).toBeVisible();
  await expect(page.locator("#outlook")).toBeVisible();
  await expect(page.getByText("App stores and public posts")).toBeVisible();
  await expect(page.locator("#linear")).toHaveCount(0);

  await page.goto("/settings/integrations");
  await expect(page.locator("#linear")).toBeVisible();
  await expect(page.locator("#slack")).toHaveCount(0);
  await expect(page.locator("#outlook")).toHaveCount(0);
});

test("old links land on Sources", async ({ page }) => {
  await page.goto("/settings/signals");
  await expect(page).toHaveURL(/\/settings\/sources#reviews$/);
  await page.goto("/settings/integrations?slack=error_denied");
  await expect(page).toHaveURL(/\/settings\/sources\?slack=error_denied$/);
});

test("the settings list has one Sources entry and no Signal sources", async ({ page }) => {
  await page.goto("/settings/sources");
  const side = page.locator("aside.side");
  await expect(side.getByRole("link", { name: "Sources" })).toHaveAttribute("aria-current", "page");
  await expect(side.getByRole("link", { name: "Signal sources" })).toHaveCount(0);
});
