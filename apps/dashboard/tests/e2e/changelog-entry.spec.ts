import { test, expect } from "@playwright/test";
import { psql } from "./helpers/mint";
import { uniqueTag } from "./helpers/unique";
import { SLUG } from "./helpers/widget-host";

// /changelog?entry=… is where an assistant sends a person to publish or delete
// one entry (lib/mcp/announce-tools). Delete asks first: that dialog once
// stayed closed, because React holds what opens inside a pending transition.

const title = `Entry ${uniqueTag()}`;

test("one entry on its own page, and Delete asks first", async ({ page }) => {
  const id = psql(`INSERT INTO changelog_entries (workspace_id, title, body) SELECT id, '${title}', 'Text' FROM workspaces WHERE slug = '${SLUG}' RETURNING id`).match(/[0-9a-f-]{36}/)![0];
  await page.goto(`/changelog?entry=${id}`);
  await expect(page.getByText(title)).toBeVisible();
  await expect(page.getByRole("button", { name: "+ New entry" })).toHaveCount(0);

  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText(title)).toBeVisible();

  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("This entry is gone.")).toBeVisible();
});
