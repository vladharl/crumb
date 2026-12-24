import { test, expect, type Page } from "@playwright/test";

// Folded, the sidebar shows icons without words. Pointing at one, or tabbing to
// it, opens the room's own pages beside it, or just its name when it has none.

test.beforeEach(async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: "crumb_side", value: "mini", url: baseURL! }]);
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.goto("/inbox");
  await page.waitForTimeout(500); // the fold settles
});

const room = (page: Page, name: string) => page.locator("aside.side nav.side-nav").getByRole("link", { name: new RegExp(`^${name}`) }).first();
const fly = (page: Page) => page.locator(".side-fly");

test("a room lists its pages, and a pick opens one", async ({ page }) => {
  await room(page, "Customers").hover();
  await expect(fly(page).getByRole("link")).toHaveText(["All customers", "Tell customers"]);
  // The panel shows whole, over the page.
  const whole = await fly(page).getByRole("link", { name: "Tell customers" }).evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.right - 4, r.top + r.height / 2));
  });
  expect(whole).toBe(true);
  await fly(page).getByRole("link", { name: "Tell customers" }).click();
  await expect(page).toHaveURL(/\/initiatives\/tell$/, { timeout: 15_000 });
  await expect(room(page, "Customers")).toHaveAttribute("aria-current", "page");
});

test("the inbox count sits on the Inbox icon", async ({ page }) => {
  const icon = (await room(page, "Inbox").boundingBox())!;
  const count = (await room(page, "Inbox").locator(".needs-count").boundingBox())!;
  expect(count.y).toBeGreaterThanOrEqual(icon.y);
  expect(count.y + count.height).toBeLessThanOrEqual(icon.y + icon.height);
});

test("rooms without pages, and Settings, show just their name", async ({ page }) => {
  for (const name of ["Home", "Inbox", "Settings"]) {
    await room(page, name).hover();
    await expect(fly(page)).toHaveText(name);
    await expect(fly(page).getByRole("link")).toHaveCount(0);
  }
  await page.mouse.move(900, 400);
  await expect(fly(page)).toHaveCount(0);
});

test("Reports starts with the questions; the rest open in place, inside the screen", async ({ page }) => {
  await room(page, "Reports").hover();
  await expect(fly(page).getByRole("link")).toHaveCount(6);
  await fly(page).getByRole("button", { name: "More reports" }).click();
  await expect(fly(page).getByRole("link", { name: "Dashboards" })).toBeVisible();
  const box = (await fly(page).boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(700);
});

test("keyboard: focus opens it, Tab goes in, Escape closes", async ({ page }) => {
  await room(page, "Inbox").focus();
  await page.keyboard.press("Tab");
  await expect(fly(page).getByRole("link", { name: "Board" })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(fly(page).getByRole("link", { name: "Board" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(fly(page)).toHaveCount(0);
  await expect(room(page, "Roadmap")).toBeFocused();
});

test("open, the sidebar has no panel: the words are there", async ({ page }) => {
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await room(page, "Reports").hover();
  await page.waitForTimeout(400);
  await expect(fly(page)).toHaveCount(0);
});
