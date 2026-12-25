import { test, expect } from "@playwright/test";
import { mintMagicLink, psql } from "./helpers/mint";

// The get started guide (/start): add an assistant, or connect tools in four
// steps, each skippable. A new admin lands on it. Uses no outside tool: a file of past requests, customers and
// revenue from a file, no ticket tool.

test.use({ storageState: { cookies: [], origins: [] } });

const tag = Date.now();
const SLUG = `e2e-start-${tag}`;
const ADMIN = `start+${tag}@example.com`;
const VIEWER = `viewer+${tag}@example.com`;

test.beforeAll(() => {
  psql(
    `WITH w AS (INSERT INTO workspaces (slug, name) VALUES ('${SLUG}', 'E2E Start ${tag}') RETURNING id)
     INSERT INTO workspace_users (workspace_id, email, name, role, initials, guide_completed_at)
     SELECT id, e, n, r, 'EE', now() FROM w,
       (VALUES ('${ADMIN}', 'Start Admin', 'admin'), ('${VIEWER}', 'Start Viewer', 'viewer')) v(e, n, r)`,
  );
});
test.afterAll(() => { psql(`DELETE FROM workspaces WHERE slug = '${SLUG}'`); });

const rules = () => psql(`SELECT string_agg(name, ',' ORDER BY position) FROM routing_rules WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = '${SLUG}')`);

async function signIn(page: import("@playwright/test").Page, email: string) {
  await page.goto(mintMagicLink(email));
  await page.getByRole("button", { name: "Continue to Crumb" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

test("an admin goes from a file of past requests to the one to start with", async ({ page }) => {
  await signIn(page, ADMIN);
  await page.goto("/start");
  await page.getByRole("link", { name: "Set up in Crumb" }).click();

  await expect(page.getByRole("heading", { name: "Where do customers tell you things today?" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Skip for now" })).toBeVisible();
  await page.getByRole("button", { name: /Where do customers tell you things today/ }).click();
  await expect(page.getByRole("option", { name: "Intercom" })).toBeVisible();
  // Not offered for now (lib/integrations/feedback/offered.ts).
  await expect(page.getByRole("option", { name: "Zendesk" })).toHaveCount(0);
  await page.getByRole("option", { name: /spreadsheet/i }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "requests.csv", mimeType: "text/csv",
    buffer: Buffer.from("title,description,email,company\nExport to Excel,We need the raw numbers,ana@small.test,Small Co\nLogin page is blank,White page after the password,bo@big.test,Big Co\n"),
  });
  await expect(page.getByRole("heading", { name: "2 requests so far" })).toBeVisible();
  await page.getByRole("link", { name: "Continue" }).click();

  await expect(page.getByRole("heading", { name: "Where do you keep what customers pay?" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "In the order they came in" })).toBeVisible();
  psql(`UPDATE accounts SET arr_cents = CASE name WHEN 'Big Co' THEN 9600000 ELSE 700000 END WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = '${SLUG}')`);
  await page.getByRole("button", { name: /Where do you keep what customers pay/ }).click();
  await page.getByRole("option", { name: /spreadsheet/i }).click();
  await expect(page.getByRole("heading", { name: "Most revenue first" })).toBeVisible();
  await page.getByRole("link", { name: "Continue" }).click();

  await expect(page.getByRole("heading", { name: "Where does your team track its work?" })).toBeVisible();
  await page.getByRole("link", { name: "Skip for now" }).click();

  await expect(page.getByRole("heading", { name: "How should Crumb work for you?" })).toBeVisible();
  await page.getByRole("button", { name: /New requests go to/ }).click();
  await page.getByRole("option", { name: "Me", exact: true }).click();
  await expect.poll(() => rules()).toBe("All other requests");
  await page.getByRole("button", { name: "Finish", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Start with this one." })).toBeVisible();
  await expect(page.getByText("Login page is blank")).toBeVisible();
  await page.getByRole("link", { name: "Open the request" }).click();
  await expect(page).toHaveURL(/\/thread\//);
  expect(psql(`SELECT setup ? 'finishedAt' FROM workspaces WHERE slug = '${SLUG}'`)).toBe("t");
});

test("an admin who skips every step is told that nothing comes in yet", async ({ page }) => {
  psql(`UPDATE workspaces SET setup = NULL WHERE slug = '${SLUG}'`);
  psql(`DELETE FROM items WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = '${SLUG}')`);
  await signIn(page, ADMIN);
  await page.goto("/start?step=1");
  for (const next of [2, 3, 4]) {
    await page.getByRole("link", { name: "Skip for now" }).click();
    await expect(page).toHaveURL(new RegExp(`step=${next}$`));
  }
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Nothing comes in yet." })).toBeVisible();
  await page.getByRole("link", { name: "Open Crumb" }).click();
  await expect(page.getByRole("link", { name: /Choose how to use Crumb/ })).toContainText("Set up");
});

test("an admin adds an assistant, and the page moves on by itself", async ({ page }) => {
  await signIn(page, ADMIN);
  await page.getByRole("link", { name: /Choose how to use Crumb/ }).click();
  await page.getByRole("link", { name: "Add to your assistant" }).click();
  await expect(page.getByRole("heading", { name: "Add Crumb to your AI assistant" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /Assistant/ }).click();
  await page.getByRole("option", { name: "ChatGPT" }).click();
  await expect(page.getByRole("heading", { name: "Add Crumb to ChatGPT" })).toBeVisible();
  await page.getByRole("button", { name: "Copy the address" }).click();
  await expect(page.getByText("Waiting for ChatGPT")).toBeVisible();

  // What signing in at /oauth/authorize leaves behind.
  psql(
    `WITH c AS (INSERT INTO oauth_clients (name, client_id, secret_hash, redirect_uris) VALUES ('ChatGPT', 'e2e-${tag}', 'x', '{https://chatgpt.com/cb}') RETURNING id)
     INSERT INTO oauth_refresh_tokens (token_hash, client_id, workspace_user_id, scopes, expires_at)
     SELECT 'e2e-${tag}', c.id, u.id, '{read,write}', now() + interval '1 day' FROM c, workspace_users u WHERE u.email = '${ADMIN}'`,
  );
  await expect(page.getByRole("heading", { name: "Now ask ChatGPT" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Go to Home" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByRole("link", { name: /Add Crumb to your AI assistant/ })).toContainText("Done");
  await expect(page.getByRole("link", { name: /Connect your tools/ })).toContainText("Optional");
  psql(`DELETE FROM oauth_clients WHERE client_id = 'e2e-${tag}'`);
});

test("a rule added later runs before the one that takes everything", async ({ page }) => {
  await signIn(page, ADMIN);
  await page.goto("/automation");
  await page.getByRole("link", { name: "Add rule" }).click();
  await page.waitForLoadState("networkidle"); // text typed before hydration is lost
  await page.getByLabel("and mentions").fill("zebra crossing");
  await page.getByRole("button", { name: /^Person/ }).click();
  await page.getByRole("option", { name: "Start Admin" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/automation$/);
  expect(rules()).toMatch(/^Zebra crossing.*,All other requests$/);
});

test("someone who can't change settings goes to Home", async ({ page }) => {
  await signIn(page, VIEWER);
  await page.goto("/start");
  await expect(page).toHaveURL(/\/home$/);
});
