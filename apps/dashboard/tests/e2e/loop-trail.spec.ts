import { test, expect } from "@playwright/test";
import { pickView, viewButton } from "./helpers/inbox-view";

// The loop reframe end-to-end: replying to a customer flips the item from
// "Your turn" to "Waiting" in the inbox. The e2e run uses the stdout email
// provider, which delivers nothing, so the composer says the customer wasn't
// emailed and the Trail shows no "was notified" crumb: those come only from
// the customer_notifications ledger, which records emails a real provider
// accepted.
test("vendor reply closes the turn: no stdout notice in Trail, item moves to Waiting", async ({ page }) => {
  await page.goto("/inbox");

  // Land on the default "Your turn" view and open its first item.
  await expect(viewButton(page)).toHaveAccessibleName(/^Inbox view: Your turn/, { timeout: 10_000 });

  const firstRowId = page.locator("text=/FB-\\d+/").first();
  await expect(firstRowId).toBeVisible({ timeout: 10_000 });
  const shortId = (await firstRowId.innerText()).trim();
  // The row's title link covers the row, so click it rather than the id cell.
  await page.locator(`a.row-link[href="/thread/${shortId}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`/thread/${shortId}$`), { timeout: 60_000 });

  // Post a customer-facing reply.
  const composer = page.getByPlaceholder(/reply|message|type/i).first();
  await composer.waitFor({ state: "visible", timeout: 10_000 });
  const replyBody = `loop e2e reply ${Date.now()}`;
  await composer.fill(replyBody);
  await page.getByRole("button", { name: /^Send (to |reply)/i }).click();
  await expect(page.locator("body")).toContainText(replyBody, { timeout: 15_000 });
  await expect(page.getByText(/Reply posted\. .+ wasn't emailed\./)).toBeVisible({ timeout: 10_000 });

  // The Trail has the reply but no notice crumb: nothing was delivered.
  await page.getByRole("button", { name: /^Show: / }).click();
  await page.getByRole("option", { name: /^Trail/ }).click();
  const trail = page.locator(".trail-timeline");
  await expect(trail).toContainText(replyBody, { timeout: 10_000 });
  await expect(trail).not.toContainText("was notified of the reply");

  // Back in the inbox, the loop's turn flipped: gone from "Your turn",
  // present under "Waiting".
  await page.goto("/inbox");
  await expect(viewButton(page)).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".list-row", { hasText: shortId })).toHaveCount(0);
  await pickView(page, "Waiting");
  await expect(page.locator(".list-row", { hasText: shortId })).toBeVisible({ timeout: 10_000 });
});
