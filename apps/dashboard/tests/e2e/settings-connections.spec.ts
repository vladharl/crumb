import { test, expect } from "@playwright/test";

// Every tool sits on one page, as three tiles. Picking one opens its card.
test("three tiles hold every tool, and picking one opens only its card", async ({ page }) => {
  await page.goto("/settings/integrations");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Connections");
  for (const tile of ["Feedback comes in", "Work goes out", "Customer data"]) {
    await expect(page.getByRole("heading", { name: tile })).toBeVisible();
  }
  await expect(page.locator("#linear")).toBeHidden();

  await page.getByRole("link", { name: /^Linear/ }).click();
  await expect(page.locator("#linear")).toBeVisible();
  await expect(page.locator("#slack")).toBeHidden();
  await expect(page.getByRole("heading", { name: "Work goes out" })).toBeHidden();

  await page.getByRole("button", { name: "All tools" }).click();
  await expect(page.getByRole("heading", { name: "Work goes out" })).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/integrations$/);
  await page.goBack();
  await expect(page.locator("#linear")).toBeVisible();
});

test("every row in the tiles opens a card", async ({ page }) => {
  await page.goto("/settings/integrations");
  const hrefs = await page.getByRole("navigation", { name: "Tools" }).getByRole("link").evaluateAll((as) => as.map((a) => a.getAttribute("href")!));
  expect(hrefs.length).toBeGreaterThan(20);
  for (const href of new Set(hrefs)) {
    await page.goto(`/settings/integrations${href}`);
    // GitHub's issues need the connection first, so its row opens that card.
    await expect(page.locator(href === "#github-community" ? "#github" : href), href).toBeVisible();
  }
});

test("links from other pages and old addresses open the right card", async ({ page }) => {
  await page.goto("/settings/sources#slack");
  await expect(page).toHaveURL(/\/settings\/integrations#slack$/);
  await expect(page.locator("#slack")).toBeVisible();
  await page.goto("/settings/signals");
  await expect(page.locator("#reviews")).toBeVisible();
  // Back from a provider's sign-in page, with its result.
  await page.goto("/settings/integrations?slack=error_denied");
  await expect(page.locator("#slack")).toBeVisible();
  await page.getByRole("button", { name: "All tools" }).click();
  await expect(page.locator("#slack")).toBeHidden();
});

test("the settings list has one entry for tools", async ({ page }) => {
  await page.goto("/settings/integrations");
  const side = page.locator("aside.side");
  await expect(side.getByRole("link", { name: "Connections" })).toHaveAttribute("aria-current", "page");
  for (const old of ["Sources", "Integrations"]) await expect(side.getByRole("link", { name: old, exact: true })).toHaveCount(0);
  await side.getByRole("link", { name: "API keys" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("API keys");
});
