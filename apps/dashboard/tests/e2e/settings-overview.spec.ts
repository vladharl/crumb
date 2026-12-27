import { test, expect } from "@playwright/test";
import { psql } from "./helpers/mint";
import { uniqueTag } from "./helpers/unique";

// /settings is now a setup-state overview (was a redirect to Team). The
// checklist derives each step from live data, so the seeded fixture gives
// deterministic done/todo states. An assistant is connected here, because the
// steps differ without one and other specs can leave one behind.
const CLIENT = `e2e-overview-${uniqueTag()}`;
test.beforeAll(() => {
  psql(
    `WITH c AS (INSERT INTO oauth_clients (name, client_id, secret_hash, redirect_uris) VALUES ('ChatGPT', '${CLIENT}', 'x', '{https://chatgpt.com/cb}') RETURNING id)
     INSERT INTO oauth_refresh_tokens (token_hash, client_id, workspace_user_id, scopes, expires_at)
     SELECT '${CLIENT}', c.id, u.id, '{read,write}', now() + interval '1 day' FROM c, workspace_users u JOIN workspaces w ON w.id = u.workspace_id WHERE w.slug = 'southbeam' LIMIT 1`,
  );
});
test.afterAll(() => { psql(`DELETE FROM oauth_clients WHERE client_id = '${CLIENT}'`); });

test("settings overview shows the setup checklist with derived states", async ({ page }) => {
  await page.goto("/settings");

  // No redirect: General renders in place.
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByText("Setup", { exact: true })).toBeVisible({ timeout: 10_000 });

  // All seven steps render.
  const checklist = page.locator(".card", { hasText: "Setup" }).first();
  for (const label of [
    "Add Crumb to your AI assistant",
    "Install the widget",
    "Set your Product URL",
    "Invite your team",
    "Wire email delivery",
    "Connect your tools",
    "Publish your roadmap",
  ]) {
    await expect(checklist.getByRole("link", { name: label })).toBeVisible();
  }

  // Seed facts: the widget has pinged (the seed stamps it) and 4 teammates are
  // seeded → both done. The e2e env has no email provider and no integrations
  // → at least those two todo.
  await expect(checklist.locator("a", { hasText: "Add Crumb to your AI assistant" })).toContainText("Done");
  await expect(checklist.locator("a", { hasText: "Install the widget" })).toContainText("Done");
  await expect(checklist.locator("a", { hasText: "Invite your team" })).toContainText("Done");
  await expect(checklist.locator("a", { hasText: "Wire email delivery" })).toContainText("Set up");
  await expect(checklist.locator("a", { hasText: "Connect your tools" })).toContainText("Set up");

  // The email delivery card moved here from Audit (admin sees the guidance).
  await expect(page.getByText("Email delivery", { exact: true })).toBeVisible();

  // Settings takes the app sidebar over, grouped by job (desktop width).
  for (const group of ["Workspace", "What customers see", "Your tools", "Requests", "Customers", "Security", "You"]) {
    await expect(page.locator(".side-sub-title", { hasText: group }).first()).toBeVisible();
  }

  // Checklist rows link onward: Invite opens the team page's invite form,
  // then drops the ?invite=1 that asked for it.
  await checklist.locator("a", { hasText: "Invite your team" }).click();
  await expect(page.getByPlaceholder("name@company.com")).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/team$/);
});
