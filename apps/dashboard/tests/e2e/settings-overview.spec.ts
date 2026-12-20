import { test, expect } from "@playwright/test";

// /settings is now a setup-state overview (was a redirect to Team). The
// checklist derives each step from live data, so the seeded fixture gives
// deterministic done/todo states.

test("settings overview shows the setup checklist with derived states", async ({ page }) => {
  await page.goto("/settings");

  // No redirect: General renders in place.
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByText("Setup", { exact: true })).toBeVisible({ timeout: 10_000 });

  // All six steps render.
  for (const label of [
    "Install the widget",
    "Set your Product URL",
    "Invite your team",
    "Wire email delivery",
    "Connect a tool",
    "Publish your roadmap",
  ]) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
  }

  // Seed facts: the widget has pinged (the seed stamps it) and 4 teammates are
  // seeded → both done. The e2e env has no email provider and no integrations
  // → at least those two todo.
  const checklist = page.locator(".card", { hasText: "Setup" }).first();
  await expect(checklist.locator("a", { hasText: "Install the widget" })).toContainText("Done");
  await expect(checklist.locator("a", { hasText: "Invite your team" })).toContainText("Done");
  await expect(checklist.locator("a", { hasText: "Wire email delivery" })).toContainText("Set up");
  await expect(checklist.locator("a", { hasText: "Connect a tool" })).toContainText("Set up");

  // The email delivery card moved here from Audit (admin sees the guidance).
  await expect(page.getByText("Email delivery", { exact: true })).toBeVisible();

  // Settings takes the app sidebar over, grouped by job (desktop width).
  for (const group of ["Workspace", "What customers see", "Connections", "Requests", "Accounts", "Security", "You"]) {
    await expect(page.locator(".side-sub-title", { hasText: group }).first()).toBeVisible();
  }

  // Checklist rows link onward: Invite opens the team page's invite form,
  // then drops the ?invite=1 that asked for it.
  await checklist.locator("a", { hasText: "Invite your team" }).click();
  await expect(page.getByPlaceholder("teammate@yourcompany.com")).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/team$/);
});
