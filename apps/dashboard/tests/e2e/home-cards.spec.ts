import { test, expect } from "@playwright/test";
import { psql } from "./helpers/mint";

// Home: the team's question cards (an admin picks them) plus one card each
// person pins for themselves.

test.afterEach(() => {
  psql(`UPDATE workspaces SET home_cards = NULL WHERE slug = 'southbeam'`);
  psql(`UPDATE workspace_users SET home_pin = NULL, home_order = NULL`);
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

test("hold a card and drag it to a new place; the order stays after a reload", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/home");
  const ids = () => page.locator("[data-card]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.card));
  await expect.poll(ids).toEqual(["needs", "build", "untold", "release", "risk"]);

  // Pick up "Which customers are at risk?" by its title and drop it on the first card's top half.
  const risk = page.locator('[data-card="risk"]').getByRole("link", { name: "Which customers are at risk?" });
  await expect(risk).toBeVisible();
  await expect(page.locator('[data-card="needs"]').getByRole("link", { name: "Waiting on you" })).toBeVisible();
  await risk.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.setViewportSize({ width: 1280, height: 2000 });
  const first = await page.locator('[data-card="needs"]').boundingBox();
  const box = (await risk.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(450);
  await page.mouse.move(first!.x + 40, first!.y + 30, { steps: 12 });
  await page.mouse.move(first!.x + 50, first!.y + 20, { steps: 4 });
  await page.mouse.up();
  await expect.poll(ids).toEqual(["risk", "needs", "build", "untold", "release"]);
  // The drop didn't open the card's link.
  await expect(page).toHaveURL(/\/home$/);

  await expect.poll(() => psql(`SELECT array_to_string(home_order, ',') FROM workspace_users WHERE home_order IS NOT NULL`).trim())
    .toBe("risk,needs,build,untold,release");
  await page.reload();
  await expect.poll(ids).toEqual(["risk", "needs", "build", "untold", "release"]);

  // Keyboard: Alt and an arrow moves the focused card.
  await page.locator('[data-card="risk"]').getByRole("link", { name: "Which customers are at risk?" }).focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(ids).toEqual(["needs", "risk", "build", "untold", "release"]);
});

test("a quick click on a card title still opens its page", async ({ page }) => {
  await page.goto("/home");
  await page.locator('[data-card="build"]').getByRole("link", { name: "What should we build?" }).click();
  await expect(page).toHaveURL(/\/insights\?v=revenue$/);
});
