import { test, expect } from "@playwright/test";
import { psql } from "./helpers/mint";

// Moving a public roadmap item with followers asks first, in a popup with
// "Don't remind me again". Cancel leaves it where it was. Once ticked, the
// next move goes straight to the Undo toast.

const SLUG = "southbeam";
const tag = Date.now();
const NAME = `Dark mode ${tag}`;
let initiativeId = "";
let shortId = "";

test.beforeAll(() => {
  const seq = 800_000 + (tag % 99_999);
  shortId = `IN-${seq}`;
  initiativeId = psql(
    `INSERT INTO initiatives (workspace_id, seq, short_id, name, is_public, roadmap_column)
     SELECT id, ${seq}, '${shortId}', '${NAME}', true, 'now' FROM workspaces WHERE slug = '${SLUG}'
     RETURNING id`,
  );
  psql(
    `INSERT INTO roadmap_follows (workspace_id, initiative_id, account_user_id)
     SELECT au.workspace_id, '${initiativeId}', au.id FROM account_users au
     JOIN workspaces w ON w.id = au.workspace_id WHERE w.slug = '${SLUG}' LIMIT 1`,
  );
});

test.afterAll(() => {
  psql(`DELETE FROM initiatives WHERE id = '${initiativeId}'`);
});

test("moving a followed public item asks first, and can stop asking", async ({ page }) => {
  await page.goto(`/initiatives/${initiativeId}`);
  await page.getByRole("button", { name: "Edit" }).click();
  const column = page.getByRole("button", { name: /^Column:/ });
  const pick = async (label: string) => { await column.click(); await page.getByRole("option", { name: label, exact: true }).click(); };
  await expect(column).toHaveAccessibleName("Column: Now", { timeout: 15_000 });

  await pick("Next");
  const dialog = page.getByRole("dialog", { name: "Email 1 follower?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(column).toHaveAccessibleName("Column: Now");

  await pick("Next");
  await dialog.getByLabel("Don't remind me again").check();
  await dialog.getByRole("button", { name: "Move and email" }).click();
  await expect(page.getByText(/Moved to Next\. Emailing its followers/)).toBeVisible();
  await expect(column).toHaveAccessibleName("Column: Next");

  // Ticked: the next move skips the popup and goes to the Undo toast.
  await pick("Later");
  await expect(page.getByText(/Moved to Later\. Emailing its followers/)).toBeVisible();
  await expect(page.getByRole("dialog", { name: /^Email / })).toHaveCount(0);
});
