import { test, expect, type Locator, type Page } from "@playwright/test";

// A click outside an open menu closes it, on every kind of menu in the app.
const MENUS: Array<{ name: string; at: string; beside?: true; open: (p: Page) => Locator; menu: (p: Page) => Locator }> = [
  { name: "the chart's split", at: "/insights?v=themes", open: p => p.getByRole("button", { name: /^Split the chart/ }), menu: p => p.getByRole("option", { name: "By status" }) },
  { name: "the report list", beside: true, at: "/insights", open: p => p.locator(".room-pick > summary"), menu: p => p.locator(".room-menu") },
  { name: "a report's more actions", at: "/insights", open: p => p.getByRole("button", { name: "More actions" }), menu: p => p.getByRole("menuitem", { name: /QBR report/ }) },
  { name: "a report's filter", beside: true, at: "/insights", open: p => p.getByRole("button", { name: /^Sort and filter/ }), menu: p => p.getByRole("dialog") },
  { name: "the inbox filter", beside: true, at: "/inbox", open: p => p.getByRole("button", { name: /^Filter/ }), menu: p => p.getByRole("dialog", { name: "Filter" }) },
  { name: "the roadmap's display menu", beside: true, at: "/initiatives", open: p => p.getByRole("button", { name: "Display" }), menu: p => p.getByRole("dialog", { name: "Display" }) },
  { name: "a row's menu", at: "/inbox?v=all", open: p => p.getByRole("button", { name: /^(More actions|Actions)/ }).first(), menu: p => p.getByRole("menu") },
  { name: "the account menu", at: "/home", open: p => p.getByRole("button", { name: "Account menu" }).filter({ visible: true }), menu: p => p.locator(".usermenu-pop") },
];

for (const m of MENUS) {
  test(`a click outside closes ${m.name}`, async ({ page }) => {
    await page.goto(m.at);
    await expect(async () => {
      if (!(await m.menu(page).isVisible())) await m.open(page).click({ timeout: 1000 });
      await expect(m.menu(page)).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    // The top edge of the page: empty on every page, and under no menu.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.mouse.click(700, 5);
    await expect(m.menu(page)).toBeHidden();
    if (!m.beside) return;
    // The empty space beside the button is outside too.
    await m.open(page).click();
    await expect(m.menu(page)).toBeVisible();
    const [b, x] = [(await m.open(page).boundingBox())!, (await m.menu(page).boundingBox())!];
    await page.mouse.click(Math.max(b.x + b.width, x.x + x.width) + 20, b.y + b.height / 2);
    await expect(m.menu(page)).toBeHidden();
  });
}
