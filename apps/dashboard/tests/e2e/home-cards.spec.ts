import { test, expect } from "@playwright/test";
import { psql } from "./helpers/mint";

// Home: the team's question cards (an admin lays them out in Edit Home, a
// small copy of the page) plus one card each person adds for themselves.

test.afterEach(() => {
  psql(`UPDATE workspaces SET home_cards = NULL, home_wide = NULL, setup_skipped_at = NULL WHERE slug = 'southbeam'`);
  psql(`UPDATE workspace_users SET home_pin = NULL, home_order = NULL, home_wide = NULL`);
});

test("default cards, then an admin lays out everyone's Home in the mockup", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto("/home");
  const main = page.locator("main");
  for (const q of ["Waiting on you", "What should we build?", "Who hasn't heard back?", "Did a release hurt reviews?", "Which customers are at risk?"]) {
    await expect(main.getByRole("link", { name: q })).toBeVisible();
  }
  await expect(main.getByRole("link", { name: "How much is coming in?" })).toHaveCount(0);

  await page.getByRole("button", { name: "Edit Home" }).click();
  const dlg = page.getByRole("dialog", { name: "Edit Home" });
  const tiles = () => dlg.locator("[data-card]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.card));
  await expect.poll(tiles).toEqual(["needs", "build", "untold", "release", "risk"]);
  await dlg.getByRole("button", { name: "What changed?" }).click();
  await dlg.getByRole("button", { name: "Remove Did a release hurt reviews?" }).click();
  await dlg.getByRole("button", { name: /^Which customers are at risk\?: half width/ }).click();
  await expect(dlg.getByRole("button", { name: /^Which customers are at risk\?: full width/ })).toHaveAttribute("aria-pressed", "true");

  // A mouse drags a tile straight away: "at risk" onto the first tile's top half.
  const from = (await dlg.locator('[data-card="risk"]').boundingBox())!;
  const to = (await dlg.locator('[data-card="needs"]').boundingBox())!;
  await page.mouse.move(from.x + 30, from.y + 14);
  await page.mouse.down();
  await page.mouse.move(to.x + 40, to.y + 10, { steps: 12 });
  await page.mouse.up();
  await expect.poll(tiles).toEqual(["risk", "needs", "build", "untold", "changed"]);

  await dlg.getByRole("button", { name: "Save" }).click();
  await expect(dlg).toHaveCount(0);

  const ids = () => page.locator("main [data-card]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.card));
  await expect.poll(ids).toEqual(["risk", "needs", "build", "untold", "changed"]);
  await expect(main.getByRole("link", { name: /Did a release hurt reviews\?/ })).toHaveCount(0);
  // Full width: the card spans the grid.
  const grid = (await page.locator("main [data-card]").first().locator("..").boundingBox())!;
  const risk = (await page.locator('main [data-card="risk"]').boundingBox())!;
  expect(risk.width).toBeGreaterThan(grid.width * 0.9);
  expect(psql(`SELECT array_to_string(home_cards, ',') || '|' || array_to_string(home_wide, ',') FROM workspaces WHERE slug = 'southbeam'`).trim())
    .toBe("risk,needs,build,untold,changed|needs,build,risk");
  // Each card's question leads to the page that answers it.
  await main.getByRole("link", { name: /What should we build\?/ }).click();
  await expect(page).toHaveURL(/\/insights\?v=revenue$/);
});

test("hold a card and drag it to a new place; the order stays after a reload", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/home");
  const ids = () => page.locator("[data-card]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.card));
  await expect.poll(ids).toEqual(["needs", "build", "untold", "release", "risk"]);

  // Pick up "Which customers are at risk?" by the empty end of its top bar
  // (not the title) and drop it on the first card's top half.
  const risk = page.locator('[data-card="risk"] .card-head');
  await expect(risk).toBeVisible();
  await expect(page.locator('[data-card="needs"]').getByRole("link", { name: "Waiting on you" })).toBeVisible();
  await risk.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.setViewportSize({ width: 1280, height: 2000 });
  const first = await page.locator('[data-card="needs"]').boundingBox();
  const box = (await risk.boundingBox())!;
  await page.mouse.move(box.x + box.width - 24, box.y + box.height / 2);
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

test("a hold below the top bar doesn't pick the card up", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 2000 });
  await page.goto("/home");
  const ids = () => page.locator("[data-card]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.card));
  await expect.poll(ids).toEqual(["needs", "build", "untold", "release", "risk"]);
  // The real cards, not their loading skeletons.
  await expect(page.locator('[data-card="risk"]').getByRole("link", { name: "Which customers are at risk?" })).toBeVisible();
  await expect(page.locator('[data-card="needs"]').getByRole("link", { name: "Waiting on you" })).toBeVisible();
  const box = async (id: string) => {
    let b = null;
    await expect.poll(async () => (b = await page.locator(`[data-card="${id}"]`).boundingBox()) !== null).toBe(true);
    return b!;
  };
  const body: { x: number; y: number; width: number; height: number } = await box("risk");
  const first: { x: number; y: number; width: number; height: number } = await box("needs");
  await page.mouse.move(body.x + body.width - 24, body.y + body.height - 12);
  await page.mouse.down();
  await page.waitForTimeout(450);
  await page.mouse.move(first.x + 40, first.y + 30, { steps: 12 });
  await page.mouse.up();
  await expect.poll(ids).toEqual(["needs", "build", "untold", "release", "risk"]);
});

test("Skip setup hides the Setup card on Home; Settings keeps it", async ({ page }) => {
  psql(`UPDATE workspaces SET setup_skipped_at = NULL WHERE slug = 'southbeam'`);
  await page.goto("/home");
  const setup = page.locator("main").getByRole("heading", { name: "Setup" });
  await expect(setup).toBeVisible();
  await page.getByRole("button", { name: "Skip setup" }).click();
  await expect(setup).toHaveCount(0);
  expect(psql(`SELECT setup_skipped_at IS NOT NULL FROM workspaces WHERE slug = 'southbeam'`).trim()).toBe("t");
  await page.goto("/settings");
  await expect(page.locator("main").getByRole("heading", { name: "Setup" })).toBeVisible();
});
