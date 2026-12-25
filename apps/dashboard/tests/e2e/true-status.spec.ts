import { test, expect } from "@playwright/test";
import { psql } from "./helpers/mint";

// A tool's state reads the same wherever it shows (Setup, a request, an alert).
const WS = "(SELECT id FROM workspaces WHERE slug = 'southbeam')";

test("a support tool counts as a connected tool in Setup", async ({ page }) => {
  const id = psql(`INSERT INTO integration_connections (workspace_id, provider, status) VALUES (${WS}, 'zendesk', 'active') RETURNING id`).split("\n")[0]!;
  try {
    await page.goto("/settings");
    await expect(page.getByRole("link", { name: /Connect your tools/ })).toContainText("Done");
    await page.goto("/settings/integrations");
    await expect(page.locator(".int-tile-row", { hasText: "Zendesk" })).toContainText("On");
  } finally {
    psql(`DELETE FROM integration_connections WHERE id = '${id}'`);
  }
});

test("Zendesk shows only in a workspace that has it connected", async ({ page }) => {
  await page.goto("/settings/integrations");
  await expect(page.locator(".int-tile-row", { hasText: "Freshdesk" })).toBeVisible();
  await expect(page.locator(".int-tile-row", { hasText: "Zendesk" })).toHaveCount(0);
  await expect(page.locator("#zendesk")).toHaveCount(0);

  const id = psql(`INSERT INTO integration_connections (workspace_id, provider, status) VALUES (${WS}, 'zendesk', 'active') RETURNING id`).split("\n")[0]!;
  try {
    // A change of hash alone does not load the page again.
    await page.goto("/settings/integrations?show=all#zendesk");
    await expect(page.locator("#zendesk").getByRole("button", { name: "Update" })).toBeVisible();
    await expect(page.locator("#zendesk").getByRole("button", { name: "Disconnect" })).toBeVisible();
  } finally {
    psql(`DELETE FROM integration_connections WHERE id = '${id}'`);
  }
});

test("a ticket in a tool that is no longer connected says its status can be old", async ({ page }) => {
  const [id, shortId] = psql(`SELECT id || ' ' || short_id FROM items WHERE workspace_id = ${WS} AND merged_into_id IS NULL ORDER BY seq LIMIT 1`).split(" ");
  psql(`INSERT INTO item_tickets (workspace_id, item_id, provider, ticket_key, status) VALUES (${WS}, '${id}', 'linear', 'E2E-901', 'In Progress')`);
  try {
    await page.goto(`/thread/${shortId}`);
    await expect(page.getByText("Linear isn't connected, so this status can be out of date.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Connect Linear" })).toHaveAttribute("href", "/settings/integrations");
  } finally {
    psql("DELETE FROM item_tickets WHERE ticket_key = 'E2E-901'");
  }
});

test("an alert that posts to Slack says when Slack isn't connected, and when it is off", async ({ page }) => {
  const config = JSON.stringify({ query: "", metric: "negative", windowHours: 24, sensitivity: "normal", perTopic: false, recipients: [], slack: { id: "C1", name: "bugs" }, webhook: false });
  psql(`INSERT INTO signal_alert_rules (workspace_id, name, enabled, config) VALUES (${WS}, 'E2E slack alert', false, '${config}')`);
  try {
    await page.goto("/automation/alerts");
    await expect(page.getByText("#bugs (Slack isn't connected)")).toBeVisible();
    await expect(page.getByText("Off", { exact: true })).toBeVisible();
  } finally {
    psql("DELETE FROM signal_alert_rules WHERE name = 'E2E slack alert'");
  }
});
