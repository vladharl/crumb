import { test, expect } from "@playwright/test";

// Smoke-test every primary destination: it must render (not redirect to
// /login), surface the app shell, and throw no uncaught errors. Guards
// against a page silently 500-ing or a nav link going nowhere.

const PAGES = [
  "/home",
  "/inbox",
  "/accounts",
  "/initiatives",
  "/insights",
  "/insights/dashboards",
  "/insights/decisions",
  "/insights/portfolio",
  "/areas",
  "/initiatives/tell",
  "/automation",
  "/automation/rules/new",
  "/automation/reply-times",
  "/automation/auto-fix",
  "/automation/alerts",
  "/automation/log",
  "/signals",
  "/signals/releases",
  "/signals/impact",
  "/changelog",
  "/needs-you",
  "/needs-you?show=activity",
  "/settings",
  "/settings/team",
  "/settings/integrations",
  "/settings/webhooks",
  "/settings/account-mapping",
  "/settings/branding",
  "/settings/install",
  "/settings/audit",
  "/settings/billing",
];

for (const path of PAGES) {
  test(`renders ${path} without errors`, async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", e => pageErrors.push(e.message));

    await page.goto(path);

    // Not bounced to login (auth/session intact).
    await expect(page).not.toHaveURL(/\/login/);
    // App shell present: the sidebar (desktop) or tab bar (phone) renders its
    // Inbox link on every page. In Settings the wide sidebar lists the
    // settings sections instead, with "Back to Crumb".
    const shellLink = path.startsWith("/settings") ? /Inbox|Back to Crumb/i : /Inbox/i;
    await expect(page.getByRole("navigation").getByRole("link", { name: shellLink }).first()).toBeVisible({ timeout: 10_000 });
    // No uncaught client exceptions.
    expect(pageErrors, `uncaught errors on ${path}: ${pageErrors.join(" | ")}`).toEqual([]);
  });
}
