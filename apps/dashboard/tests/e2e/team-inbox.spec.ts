import { test, expect } from "@playwright/test";
import { firstShortId, pickView } from "./helpers/inbox-view";

// Who has what: the Owner menu lists each person's work, and a row nobody has
// taken is given to someone in place.
test("an unowned row is assigned from the list, and the owner menu counts it", async ({ page }) => {
  await page.goto("/inbox");
  await pickView(page, "All");
  const row = page.locator(".inbox-row", { has: page.getByRole("button", { name: /^Assign FB-/ }) }).first();
  const id = await firstShortId(row);
  await page.getByRole("button", { name: `Assign ${id}` }).click();
  await page.getByRole("menuitem", { name: /Sarah Klein/ }).click();
  await expect(page.getByRole("button", { name: `Assign ${id}` })).toHaveCount(0, { timeout: 10_000 });

  await page.getByRole("button", { name: /^Owner/ }).click();
  await page.getByRole("option", { name: /^Sarah Klein · \d+ open/ }).click();
  await expect(page.locator(`a.row-link[href="/thread/${id}"]`)).toBeVisible();
});

// "I'll let you know tomorrow" becomes a reminder the teammate can see and drop.
test("a promise in a reply sets a reminder on the request", async ({ page }) => {
  await page.goto("/inbox");
  await page.goto(`/thread/${await firstShortId(page)}`);
  const remind = page.locator(".card-foot").getByRole("button", { name: "Remind me to write back" });
  await expect(remind).toContainText("No reminder");
  await page.getByPlaceholder(/^Reply to/).fill("Thanks. We'll let you know when it ships.");
  await expect(remind).toContainText("Remind me when it ships");
  // Not the arrow beside it ("Send and close").
  await page.getByRole("button", { name: /^Send (to |reply)/i }).click();
  const saved = page.locator("#details").getByRole("button", { name: "Remind me to write back" });
  await expect(saved).toContainText("When it ships", { timeout: 10_000 });
  await saved.click();
  await page.getByRole("option", { name: "No reminder" }).click();
  await expect(saved).toHaveCount(0, { timeout: 10_000 });
});
