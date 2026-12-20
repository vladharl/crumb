import { test, expect } from "@playwright/test";

// The app's menus, grouped by job: Listen, Plan, Learn, Tell. Insights' own
// pages sit under it, Settings takes the sidebar over with a way back, and the
// avatar menu no longer repeats Settings. Phone: Initiatives is a tab, and
// the More sheet keeps the same groups.

test("wide sidebar groups pages by job", async ({ page }) => {
  await page.goto("/insights");
  const side = page.locator("aside.side");
  for (const group of ["Listen", "Plan", "Learn", "Tell"]) {
    await expect(side.getByRole("group", { name: group })).toBeVisible();
  }
  // Insights' pages are one click away.
  await side.getByRole("link", { name: "Dashboards" }).click();
  await expect(page).toHaveURL(/\/insights\/dashboards$/);
  await expect(side.getByRole("link", { name: "Dashboards" })).toHaveAttribute("aria-current", "page");
  await expect(side.getByRole("link", { name: "Insights", exact: true })).not.toHaveAttribute("aria-current", "page");
  await side.getByRole("link", { name: "Decision log" }).click();
  await expect(page).toHaveURL(/\/insights\/decisions$/);

  // Ideas portal: its settings while the portal is unpublished (seed default).
  await expect(side.getByRole("link", { name: /Ideas portal/ })).toHaveAttribute("href", /\/settings\/portal$|\/ideas$/);
});

test("Settings takes the sidebar over and Back returns", async ({ page }) => {
  await page.goto("/accounts");
  const side = page.locator("aside.side");
  await side.getByRole("link", { name: /^Settings/ }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(side.getByRole("group", { name: "Listen" })).toHaveCount(0);
  await expect(side.locator(".side-sub-title", { hasText: "Connect" })).toBeVisible();
  await side.getByRole("link", { name: "Integrations" }).click();
  await expect(page).toHaveURL(/\/settings\/integrations$/);
  await side.getByRole("link", { name: "Back to Crumb" }).click();
  await expect(page).toHaveURL(/\/accounts$/);
});

test("avatar menu does not repeat Settings", async ({ page }) => {
  await page.goto("/inbox");
  await page.locator("aside.side").getByRole("button", { name: "Account menu" }).click();
  const pop = page.locator(".usermenu-pop");
  await expect(pop.getByText("Sign out")).toBeVisible();
  await expect(pop.getByRole("link", { name: "Settings" })).toHaveCount(0);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("tab bar and More sheet", async ({ page }) => {
    await page.goto("/inbox");
    const bar = page.locator("nav.tabbar");
    for (const tab of ["Needs you", "Inbox", "Initiatives", "Insights"]) {
      await expect(bar.getByRole("link", { name: new RegExp(tab) })).toBeVisible();
    }
    await bar.getByRole("button", { name: /More/ }).click();
    const sheet = page.locator("#mobile-nav");
    for (const group of ["Listen", "Plan", "Learn", "Tell"]) {
      await expect(sheet.getByRole("group", { name: group })).toBeVisible();
    }
    await expect(sheet.getByRole("link", { name: "Accounts" })).toBeVisible();
    await sheet.getByRole("link", { name: "Dashboards" }).click();
    await expect(page).toHaveURL(/\/insights\/dashboards$/);
    // Insights' tab stays lit on its own pages.
    await expect(bar.getByRole("link", { name: /Insights/ })).toHaveAttribute("aria-current", "page");
  });
});

test("the selection pill slides to the picked item", async ({ page }) => {
  await page.goto("/inbox");
  const nav = page.locator("aside.side nav.side-nav");
  const pill = nav.locator(".nav-glide");
  await expect(pill).toHaveAttribute("data-on", "1");
  const box = async (loc: ReturnType<typeof page.locator>) => (await loc.boundingBox())!;
  const inbox = await box(nav.getByRole("link", { name: /^Inbox/ }));
  await expect.poll(async () => Math.round((await box(pill)).y)).toBe(Math.round(inbox.y));

  await nav.getByRole("link", { name: "Map" }).click();
  await expect(page).toHaveURL(/\/areas$/);
  const map = await box(nav.getByRole("link", { name: "Map" }));
  // Once the slide ends, it sits on Map, sized like it.
  await expect.poll(async () => Math.round((await box(pill)).y)).toBe(Math.round(map.y));
  await expect.poll(async () => Math.round((await box(pill)).height)).toBe(Math.round(map.height));
});
