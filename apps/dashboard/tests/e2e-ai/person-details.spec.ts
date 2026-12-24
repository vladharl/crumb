import { execFileSync } from "node:child_process";
import { test, expect } from "@playwright/test";
import { uniqueTag } from "../e2e/helpers/unique";

// A person on a customer's page opens their details.
const DB = process.env.DATABASE_URL ?? "postgres://crumb:crumb@localhost:5432/crumb";
const sql = (q: string) => execFileSync("psql", [DB, "-Atc", q]).toString().trim();

test("a person opens with their email, dates, language and requests", async ({ page }) => {
  const [account, person, email, requests] = sql(`SELECT u.account_id, u.id, u.email, count(DISTINCT coalesce(i.merged_into_id, i.id))
    FROM account_users u JOIN workspaces w ON w.id = u.workspace_id JOIN items i ON i.submitter_id = u.id
    WHERE w.slug = 'southbeam' AND u.email NOT LIKE '%.invalid' GROUP BY u.id ORDER BY 4 DESC LIMIT 1`).split("|") as [string, string, string, string];
  // Other specs send requests as people who share a first name.
  const name = `Cara ${uniqueTag()}`;
  sql(`UPDATE account_users SET last_seen_at = NULL, name = '${name}' WHERE id = '${person}'`);
  sql(`DELETE FROM usage_events WHERE account_user_id = '${person}'`);
  await page.goto(`/accounts/${account}`);
  const row = page.locator(".person-row", { hasText: name });
  await expect(row).toContainText(`${requests} request`);
  const dialog = page.getByRole("dialog", { name });
  // The first click can land before the page is live.
  await expect(async () => { await row.click({ timeout: 1000 }); await expect(dialog).toBeVisible({ timeout: 1000 }); }).toPass();
  await expect(dialog.getByRole("link", { name: email })).toBeVisible();
  await expect(dialog.locator(".person-fact", { hasText: "Last seen" })).toContainText("Not recorded");
  // Any customer's list but Crumb's own has no sign-in to show.
  await expect(dialog.getByText("Last sign-in")).toHaveCount(0);
  await expect(dialog.locator("a.person-row[href^='/thread/']").first()).toBeVisible();
  await expect(dialog.getByRole("heading", { name: `Requests · ${requests}` })).toBeVisible();

  await dialog.getByRole("button", { name: /Email language/ }).click();
  await dialog.getByRole("option", { name: "Deutsch" }).click();
  await expect.poll(() => sql(`SELECT locale FROM account_users WHERE id = '${person}'`)).toBe("de");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  sql(`UPDATE account_users SET locale = NULL WHERE id = '${person}'`);
});
