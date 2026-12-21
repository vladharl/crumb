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
  await expect(side.locator(".side-sub-title", { hasText: "Connections" })).toBeVisible();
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

test("Settings: global search finds settings, and pages that share an entry", async ({ page }) => {
  await page.goto("/inbox");
  await expect(page.locator("aside.side").getByRole("searchbox", { name: "Find a setting" })).toHaveCount(0);
  // ⌘K finds a setting by an old name.
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog");
  await palette.getByRole("combobox").fill("audit");
  await palette.getByRole("option", { name: /Settings → Logs$/ }).click();
  await expect(page).toHaveURL(/\/settings\/audit$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Logs");
  // The Logs entry holds two pages: a dropdown switches between them.
  const side = page.locator("aside.side");
  await page.getByRole("button", { name: /Logs: show/ }).click();
  await page.getByRole("option", { name: "Security" }).click();
  await expect(page).toHaveURL(/\/settings\/security-log$/);
  await expect(side.getByRole("link", { name: "Logs" })).toHaveAttribute("aria-current", "page");
});

test("the sidebar folds to its icons and remembers it", async ({ page }) => {
  await page.goto("/insights/dashboards");
  const app = page.locator(".app");
  const side = page.locator("aside.side");
  await side.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(app).toHaveAttribute("data-side", "mini");
  await expect.poll(async () => Math.round((await side.boundingBox())!.width)).toBeLessThan(90);
  // Dashboards is folded away, so its parent Insights carries the pill.
  const pill = side.locator(".nav-glide");
  const insights = side.getByRole("link", { name: "Insights", exact: true });
  const gap = async (a: typeof pill, b: typeof pill) => Math.round((await a.boundingBox())!.y - (await b.boundingBox())!.y);
  await expect.poll(() => gap(pill, insights)).toBe(0);
  // The pill still slides when folded.
  await side.getByRole("link", { name: "Accounts" }).click();
  await expect(page).toHaveURL(/\/accounts$/);
  await expect.poll(() => gap(pill, side.getByRole("link", { name: "Accounts" }))).toBe(0);
  // Remembered on the next load.
  await page.reload();
  await expect(app).toHaveAttribute("data-side", "mini");
  await side.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(app).not.toHaveAttribute("data-side", "mini");
});

test("the avatar menu opens beside the folded sidebar, not clipped", async ({ page }) => {
  await page.goto("/inbox");
  const side = page.locator("aside.side");
  await side.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.locator(".app")).toHaveAttribute("data-side", "mini");
  await page.waitForTimeout(600);
  await side.getByRole("button", { name: "Account menu" }).click();
  const pop = page.locator(".usermenu-pop");
  const signOut = pop.getByText("Sign out");
  await expect(signOut).toBeVisible();
  // Its left edge clears the bar, so nothing in it is cut off.
  const bar = (await side.boundingBox())!;
  const box = (await pop.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(bar.x + bar.width);
  await signOut.hover();
});

test("a menu that opens near the sidebar stays clear of it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/settings/portal");
  const trigger = page.getByRole("button", { name: /Accounts with a private board/ });
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click();
  const menu = page.getByRole("menu", { name: "Accounts with a private board" });
  await expect(menu).toBeVisible();
  const side = await page.locator("aside.side").boundingBox();
  const box = await menu.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(side!.x + side!.width);
});

test("folded, every sidebar icon sits on the same center line", async ({ page, context }) => {
  await context.addCookies([{ name: "crumb_side", value: "mini", url: "http://localhost:3000" }]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/inbox");
  await page.waitForTimeout(600); // the fold animation settles
  const centers = await page.evaluate(() => [...document.querySelectorAll("aside.side a, aside.side button")]
    .filter(e => (e as HTMLElement).offsetParent)
    .map(e => e.querySelector("svg, .avatar"))
    .filter(Boolean)
    .map(i => { const r = i!.getBoundingClientRect(); return Math.round(r.left + r.width / 2); }));
  expect(centers.length).toBeGreaterThan(10);
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
});
