import { test, expect } from "@playwright/test";
import { firstShortId, pickView } from "./helpers/inbox-view";

// The per-row "⋯" action menu: single-item triage without the checkbox→bulk
// flow. Covers assign (a colleague's request leaves your view) and status (a status that can
// email the customer asks first, then the item moves to the Closed tab via the
// loop-turn derivation).

test("row ⋯ menu assigns a teammate, and the row moves to the colleague's view", async ({ page }) => {
  await page.goto("/inbox");

  const shortId = await firstShortId(page);
  const row = page.locator(".list-row", { hasText: shortId });

  await row.getByRole("button", { name: `Actions for ${shortId}` }).click();
  await page.getByRole("menu").getByText("Assign to…").click();
  await page.getByRole("menu").getByText("Ravi Patel").click();

  // It is the colleague's to answer now: a message says so, and the row moves.
  await expect(page.getByText(`${shortId} assigned to Ravi Patel.`)).toBeVisible({ timeout: 10_000 });
  await expect(row).toHaveCount(0, { timeout: 10_000 });
  await pickView(page, "Needs a colleague's reply");
  await expect(row.getByText("RP", { exact: true })).toBeVisible({ timeout: 10_000 });
});

test("row ⋯ menu sets status and the loop moves to Closed", async ({ page }) => {
  // A seeded request, so one whose customer can be emailed and an outcome asks
  // first. The newest row may not be: requests captured from email, Slack or a
  // connector never email their submitter, so their menu moves without asking.
  await page.goto("/inbox?tab=others&q=Datepicker");

  const row = page.locator(".list-row", { hasText: "Datepicker" }).first();
  await expect(row).toBeVisible({ timeout: 10_000 });
  const shortId = await firstShortId(row);

  await row.getByRole("button", { name: `Actions for ${shortId}` }).click();
  await page.getByRole("menu").getByText("Set status…").click();
  await page.getByRole("menu").getByText("Shipped").click();
  await page.getByRole("dialog").getByRole("button", { name: "Move to Shipped" }).click();

  // Shipped is a terminal status: the loop closes, so the item leaves the
  // "Needs a colleague's reply" view and appears under Closed.
  await expect(page.locator(".list-row", { hasText: shortId })).toHaveCount(0, { timeout: 10_000 });
  await pickView(page, "Closed");
  await expect(page.locator(".list-row", { hasText: shortId })).toBeVisible({ timeout: 10_000 });
});
