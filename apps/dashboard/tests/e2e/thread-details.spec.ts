import { test, expect } from "@playwright/test";
import { firstShortId } from "./helpers/inbox-view";

// The thread's Details card: single-item assignee + type edits in place
// (previously display-only; assignment used to require the inbox bulk bar).

test("thread Details card edits assignee and type in place", async ({ page }) => {
  await page.goto("/inbox");
  const shortId = await firstShortId(page);
  // The row's title link covers the row, so click it rather than the id cell.
  await page.locator(`a.row-link[href="/thread/${shortId}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`/thread/${shortId}$`), { timeout: 60_000 });

  const details = page.locator("#details");
  await expect(details).toBeVisible({ timeout: 10_000 });

  // Assign to a teammate via the Details dropdown.
  await details.getByRole("button", { name: "Person" }).click();
  await page.getByRole("option", { name: "Sarah Klein" }).click();
  await expect(details.getByRole("button", { name: "Person" })).toContainText("Sarah Klein", { timeout: 10_000 });

  // The type sits under All details, which stays open on the next visit.
  await details.getByRole("button", { name: "All details" }).click();
  // Change the type; persists across a reload.
  await details.getByRole("button", { name: "Type" }).click();
  await page.getByRole("option", { name: "Bug" }).click();
  await expect(details.getByRole("button", { name: "Type" })).toContainText("Bug", { timeout: 10_000 });

  await page.reload();
  const detailsAfter = page.locator("#details");
  await expect(detailsAfter.getByRole("button", { name: "Person" })).toContainText("Sarah Klein", { timeout: 10_000 });
  await expect(detailsAfter.getByRole("button", { name: "Type" })).toContainText("Bug");
});

test("the status changes from the details, and one that needs a reason asks for it", async ({ page }) => {
  await page.goto("/inbox");
  const shortId = await firstShortId(page);
  await page.goto(`/thread/${shortId}`);
  const details = page.locator("#details");
  const status = details.getByRole("button", { name: /^Status/ });
  await status.click();
  await page.getByRole("option", { name: /^Won.t ship/ }).click();
  await expect(details.getByRole("textbox", { name: /^Reason for/ })).toBeVisible();
  await details.getByRole("button", { name: "Cancel" }).click();
  await expect(details.getByRole("textbox", { name: /^Reason for/ })).toHaveCount(0);
});
