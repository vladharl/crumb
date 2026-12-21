import { test, expect } from "@playwright/test";
import { psql } from "./helpers/mint";

// Home: the team's question cards (an admin picks them) plus one card each
// person pins for themselves.

test.afterEach(() => {
  psql(`UPDATE workspaces SET home_cards = NULL WHERE slug = 'southbeam'`);
  psql(`UPDATE workspace_users SET home_pin = NULL`);
});

test("default cards, then an admin adds one and pins another", async ({ page }) => {
  await page.goto("/home");
  const main = page.locator("main");
  for (const q of ["Waiting on you", "What should we build?", "Who hasn't heard back?", "Did a release hurt reviews?", "Which customers are at risk?"]) {
    await expect(main.getByRole("link", { name: q })).toBeVisible();
  }
  await expect(main.getByRole("link", { name: "How much is coming in?" })).toHaveCount(0);

  await page.getByRole("button", { name: "Edit cards" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByRole("combobox", { name: "Add a card" }).selectOption({ label: "What changed?" });
  await dlg.getByRole("button", { name: "Remove Did a release hurt reviews?" }).click();
  await dlg.getByLabel("Your extra card").selectOption({ label: "How much is coming in?" });
  await dlg.getByRole("button", { name: "Save" }).click();
  await expect(dlg).toHaveCount(0);

  await expect(main.getByRole("link", { name: /What changed\?/ })).toBeVisible();
  await expect(main.getByRole("link", { name: /Did a release hurt reviews\?/ })).toHaveCount(0);
  await expect(main.getByRole("link", { name: /How much is coming in\?.*Pinned by you/ })).toBeVisible();
  // Each card's question leads to the page that answers it.
  await main.getByRole("link", { name: /What should we build\?/ }).click();
  await expect(page).toHaveURL(/\/insights\?v=revenue$/);
});
