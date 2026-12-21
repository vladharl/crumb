import { test, expect } from "@playwright/test";
import { psql } from "./helpers/mint";

// The Tell step on a shipped request: who will be emailed, who asked in
// another tool (with a link there), and "Mark told" for those.

const WS = `(SELECT id FROM workspaces WHERE slug = 'southbeam')`;
let shortId = "";
let before: { status: string; source: string; url: string } = { status: "", source: "", url: "" };

test.beforeAll(() => {
  const row = psql(`SELECT short_id || '|' || status || '|' || coalesce(source, '') || '|' || coalesce(source_url, '') FROM items
    WHERE workspace_id = ${WS} AND merged_into_id IS NULL AND status IN ('open','review','planned','progress') ORDER BY created_at LIMIT 1`);
  const [id, status, source, url] = row.split("|");
  shortId = id;
  before = { status, source, url };
  psql(`UPDATE items SET status = 'shipped', source = 'zendesk', source_url = 'https://acme.zendesk.test/agent/tickets/42' WHERE workspace_id = ${WS} AND short_id = '${shortId}'`);
  psql(`DELETE FROM customer_notifications WHERE item_id = (SELECT id FROM items WHERE workspace_id = ${WS} AND short_id = '${shortId}')`);
});
test.afterAll(() => {
  psql(`DELETE FROM customer_notifications WHERE item_id = (SELECT id FROM items WHERE workspace_id = ${WS} AND short_id = '${shortId}')`);
  psql(`UPDATE items SET status = '${before.status}', source = ${before.source ? `'${before.source}'` : "NULL"}, source_url = ${before.url ? `'${before.url}'` : "NULL"} WHERE workspace_id = ${WS} AND short_id = '${shortId}'`);
});

test("a customer who asked in Zendesk gets a link there and is marked told", async ({ page }) => {
  await page.goto(`/thread/${shortId}`);
  const tell = page.locator("#tell");
  await expect(tell.getByText(/Tell them it shipped · 1/)).toBeVisible();
  await expect(tell.getByText("Asked in Zendesk")).toBeVisible();
  await expect(tell.getByRole("link", { name: "Open in Zendesk" })).toHaveAttribute("href", "https://acme.zendesk.test/agent/tickets/42");
  await tell.getByRole("button", { name: "Mark told" }).click();
  await expect(tell.getByText("Everyone was told")).toBeVisible();
  await expect(tell.getByText("Told", { exact: true })).toBeVisible();
  expect(psql(`SELECT channel FROM customer_notifications WHERE item_id = (SELECT id FROM items WHERE workspace_id = ${WS} AND short_id = '${shortId}')`)).toBe("manual");
});
