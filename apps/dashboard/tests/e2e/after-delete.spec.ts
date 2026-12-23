import { test, expect, type Page } from "@playwright/test";
import { psql } from "./helpers/mint";
import { uniqueTag } from "./helpers/unique";

// Deleting what's on screen goes back to the page you came from, with the
// deleted thing off it, and nothing asks for a manual refresh.

const WS = "(SELECT id FROM workspaces WHERE slug = 'southbeam')";
const itemExists = (title: string) =>
  psql(`SELECT count(*) FROM items WHERE workspace_id = ${WS} AND title = '${title}'`) === "1";

// A request at a seeded account, opened later through the app's own links.
function addItem(title: string): { shortId: string; accountId: string } {
  const n = 5000 + Math.floor(Math.random() * 900_000);
  const shortId = `FB-${n}`;
  const accountId = psql(`SELECT account_id FROM items WHERE workspace_id = ${WS} AND account_id IS NOT NULL ORDER BY created_at LIMIT 1`);
  psql(`INSERT INTO items (workspace_id, seq, short_id, title, body, type, status, account_id, submitter_id)
        SELECT workspace_id, ${n}, '${shortId}', '${title}', 'x', type, 'open', account_id, submitter_id
        FROM items WHERE workspace_id = ${WS} AND account_id = '${accountId}' ORDER BY created_at LIMIT 1`.replace(/\s+/g, " "));
  return { shortId, accountId };
}

async function deleteHere(page: Page) {
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
}

test("deleting a request opened from an account goes back to that account, and Undo brings it back", async ({ page }) => {
  const title = `Account delete ${uniqueTag()}`;
  const { shortId, accountId } = addItem(title);
  const row = page.locator(`a[href="/thread/${shortId}"]`).first();

  await page.goto(`/accounts/${accountId}`);
  await row.click();
  await page.waitForURL(`**/thread/${shortId}`);
  await deleteHere(page);
  // Back at once, with the row gone while Undo is still open.
  await page.waitForURL(`**/accounts/${accountId}`, { timeout: 4_000 });
  await expect(row).toBeHidden();
  expect(itemExists(title)).toBe(true);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(row).toBeVisible();
  expect(itemExists(title)).toBe(true);

  await row.click();
  await page.waitForURL(`**/thread/${shortId}`);
  await deleteHere(page);
  await page.waitForURL(`**/accounts/${accountId}`, { timeout: 4_000 });
  await expect.poll(() => itemExists(title), { timeout: 15_000 }).toBe(false);
  // The refreshed page no longer has the row at all.
  await expect(row).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/accounts/${accountId}$`));
});

test("deleting a request opened from a filtered inbox keeps the filter", async ({ page }) => {
  const title = `Filter delete ${uniqueTag()}`;
  const { shortId } = addItem(title);
  await page.goto("/inbox?sort=newest");
  await page.locator(`a[href="/thread/${shortId}"]`).first().click();
  await page.waitForURL(`**/thread/${shortId}`);
  await deleteHere(page);
  await page.waitForURL("**/inbox?sort=newest", { timeout: 4_000 });
  await expect(page.getByText(title)).toHaveCount(0);
  await expect.poll(() => itemExists(title), { timeout: 15_000 }).toBe(false);
  await expect(page.getByText(title)).toHaveCount(0);
});

test("a request opened by its link goes to the inbox once deleted", async ({ page }) => {
  const title = `Link delete ${uniqueTag()}`;
  const { shortId } = addItem(title);
  await page.goto(`/thread/${shortId}`);
  await deleteHere(page);
  await page.waitForURL("**/inbox", { timeout: 4_000 });
  await expect(page.getByText(title)).toHaveCount(0);
  // Closing or leaving the app during the Undo window still deletes it.
  await page.goto("about:blank");
  await expect.poll(() => itemExists(title), { timeout: 10_000 }).toBe(false);
});

test("deleting a dashboard goes back to the list without it", async ({ page }) => {
  const name = `Board ${uniqueTag()}`;
  await page.goto("/insights/dashboards");
  await page.getByRole("button", { name: "New dashboard" }).click();
  await page.getByLabel("Name").first().fill(name);
  await page.getByRole("button", { name: /^(Save|Create)/ }).first().click();
  await page.waitForURL(/\/insights\/dashboards\/[0-9a-f-]{36}$/);
  await deleteHere(page);
  await page.waitForURL(/\/insights\/dashboards$/, { timeout: 10_000 });
  await expect(page.locator("main").getByText(name)).toHaveCount(0);
  expect(psql(`SELECT count(*) FROM dashboards WHERE name = '${name}'`)).toBe("0");
});

test("going back to a page shows what changed meanwhile", async ({ page }) => {
  const title = `Back fresh ${uniqueTag()}`;
  const { shortId, accountId } = addItem(title);
  await page.goto(`/accounts/${accountId}`);
  await page.locator(`a[href="/thread/${shortId}"]`).first().click();
  await page.waitForURL(`**/thread/${shortId}`);
  // Someone else renames it.
  psql(`UPDATE items SET title = '${title} renamed' WHERE short_id = '${shortId}' AND workspace_id = ${WS}`);
  await page.goBack();
  await page.waitForURL(`**/accounts/${accountId}`);
  await expect(page.getByText(`${title} renamed`).first()).toBeVisible({ timeout: 10_000 });
});

test("two deletes in a row each go back to the same list", async ({ page }) => {
  const a = addItem(`Chain one ${uniqueTag()}`);
  const b = addItem(`Chain two ${uniqueTag()}`);
  await page.goto("/inbox?sort=newest");
  for (const { shortId } of [a, b]) {
    await page.locator(`a[href="/thread/${shortId}"]`).first().click();
    await page.waitForURL(`**/thread/${shortId}`);
    await deleteHere(page);
    await page.waitForURL("**/inbox?sort=newest", { timeout: 4_000 });
    await expect(page.locator(`a[href="/thread/${shortId}"]`)).toHaveCount(0);
  }
});

test("deleting a request takes what was merged into it along, unless that's turned off", async ({ page }) => {
  for (const keep of [false, true]) {
    const title = `Original ${uniqueTag()}`;
    const mergedTitle = `Merged ${uniqueTag()}`;
    const original = addItem(title);
    const merged = addItem(mergedTitle);
    psql(`UPDATE items SET status = 'duplicate', merged_at = now(), merged_into_id = (SELECT id FROM items WHERE short_id = '${original.shortId}' AND workspace_id = ${WS}) WHERE short_id = '${merged.shortId}' AND workspace_id = ${WS}`);

    await page.goto("/inbox?sort=newest");
    await page.locator(`a[href="/thread/${original.shortId}"]`).first().click();
    await page.waitForURL(`**/thread/${original.shortId}`);
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const option = dialog.getByLabel("Also delete the 1 request merged into it");
    await expect(option).toBeChecked();
    if (keep) await option.uncheck();
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await page.waitForURL("**/inbox?sort=newest", { timeout: 4_000 });
    await expect.poll(() => itemExists(title), { timeout: 15_000 }).toBe(false);
    expect(itemExists(mergedTitle)).toBe(keep);
    await expect(page.locator(`a[href="/thread/${merged.shortId}"]`)).toHaveCount(keep ? 1 : 0);
  }
});
