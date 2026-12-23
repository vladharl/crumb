import { test, expect } from "@playwright/test";

// The six rooms: Home, Inbox, Roadmap, Customers, Reports, Automation, the same for
// everyone. A room's own pages are tabs (Roadmap) or one dropdown (Reports)
// above the page, not sidebar entries. Settings takes the sidebar over with a
// way back, and the avatar menu does not repeat Settings.

test("the sidebar holds the six rooms and Settings", async ({ page }) => {
  await page.goto("/home");
  const side = page.locator("aside.side");
  for (const room of ["Home", "Inbox", "Roadmap", "Customers", "Reports", "Automation", "Settings"]) {
    await expect(side.getByRole("link", { name: new RegExp(`^${room}`) })).toBeVisible();
  }
  for (const gone of ["Signals", "Initiatives", "Map", "Insights", "Needs you"]) {
    await expect(side.getByRole("link", { name: new RegExp(`^${gone}`) })).toHaveCount(0);
  }
  await expect(side.getByRole("link", { name: /^Home/ })).toHaveAttribute("aria-current", "page");
});

test("Roadmap's pages are tabs, and the room stays lit on each", async ({ page }) => {
  await page.goto("/initiatives");
  const side = page.locator("aside.side");
  const tabs = page.getByRole("navigation", { name: "Roadmap" });
  await tabs.getByRole("link", { name: "Areas" }).click();
  await expect(page).toHaveURL(/\/areas$/);
  await expect(tabs.getByRole("link", { name: "Areas" })).toHaveAttribute("aria-current", "page");
  await expect(side.getByRole("link", { name: /^Roadmap/ })).toHaveAttribute("aria-current", "page");
  await tabs.getByRole("link", { name: "Changelog" }).click();
  await expect(page).toHaveURL(/\/changelog$/);
  // Ideas portal: its settings while the portal is unpublished (seed default).
  await expect(tabs.getByRole("link", { name: /Ideas portal/ })).toHaveAttribute("href", /\/settings\/portal$|\/ideas$/);
});

test("Reports: one dropdown holds every report", async ({ page }) => {
  await page.goto("/insights");
  const side = page.locator("aside.side");
  await page.getByText("Report:").click();
  await page.getByRole("group", { name: "Reports" }).getByRole("link", { name: "Why we said no" }).click();
  await expect(page).toHaveURL(/\/insights\/decisions$/, { timeout: 15_000 });
  await expect(side.getByRole("link", { name: /^Reports/ })).toHaveAttribute("aria-current", "page");
  await page.getByText("Report:").click();
  await page.getByRole("group", { name: "Reports" }).getByRole("link", { name: "App releases and reviews" }).click();
  await expect(page).toHaveURL(/\/signals\/releases$/);
  await expect(page.getByText("Report:")).toContainText("App releases and reviews");
});

test("Settings takes the sidebar over and Back returns", async ({ page }) => {
  await page.goto("/accounts");
  const side = page.locator("aside.side");
  await side.getByRole("link", { name: /^Settings/ }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(side.getByRole("link", { name: /^Roadmap/ })).toHaveCount(0);
  await expect(side.locator(".side-sub-title", { hasText: "Your tools" })).toBeVisible();
  await side.getByRole("link", { name: "Connections" }).click();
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
    for (const tab of ["Home", "Inbox", "Roadmap", "Customers"]) {
      await expect(bar.getByRole("link", { name: new RegExp(tab) })).toBeVisible();
    }
    await bar.getByRole("button", { name: /More/ }).click();
    const sheet = page.locator("#mobile-nav");
    await sheet.getByRole("link", { name: /^Reports/ }).click();
    await expect(page).toHaveURL(/\/insights$/);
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

  await nav.getByRole("link", { name: /^Roadmap/ }).click();
  await expect(page).toHaveURL(/\/initiatives$/);
  const road = await box(nav.getByRole("link", { name: /^Roadmap/ }));
  // Once the slide ends, it sits on Roadmap, sized like it.
  await expect.poll(async () => Math.round((await box(pill)).y)).toBe(Math.round(road.y));
  await expect.poll(async () => Math.round((await box(pill)).height)).toBe(Math.round(road.height));
});

test("Settings: global search finds settings, and pages that share an entry", async ({ page }) => {
  await page.goto("/inbox");
  await expect(page.locator("aside.side").getByRole("searchbox", { name: "Find a setting" })).toHaveCount(0);
  // ⌘K finds a setting by an old name.
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog");
  await palette.getByRole("combobox").fill("audit");
  await palette.getByRole("option", { name: /Settings → Logs$/ }).click();
  await expect(page).toHaveURL(/\/settings\/audit$/, { timeout: 15_000 });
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
  // Dashboards is a report, so Reports carries the pill.
  const pill = side.locator(".nav-glide");
  const reports = side.getByRole("link", { name: /^Reports/ });
  const gap = async (a: typeof pill, b: typeof pill) => Math.round((await a.boundingBox())!.y - (await b.boundingBox())!.y);
  await expect.poll(() => gap(pill, reports)).toBe(0);
  // The pill still slides when folded.
  await side.getByRole("link", { name: /^Customers/ }).click();
  await expect(page).toHaveURL(/\/accounts$/);
  await expect.poll(() => gap(pill, side.getByRole("link", { name: /^Customers/ }))).toBe(0);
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
  const trigger = page.getByRole("button", { name: /Customers with a private board/ });
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click();
  const menu = page.getByRole("menu", { name: "Customers with a private board" });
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
