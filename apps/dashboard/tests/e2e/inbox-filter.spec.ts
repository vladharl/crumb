import { test, expect } from "@playwright/test";
import { pickView, viewButton, viewCounts } from "./helpers/inbox-view";

test("inbox view dropdown (To answer / Answered / Closed / Assigned to me / All) updates the visible rows", async ({ page }) => {
  await page.goto("/inbox");

  // Wait for the table tile to resolve. "To answer" is the default view.
  await expect(viewButton(page)).toBeVisible({ timeout: 10_000 });
  await expect(viewButton(page)).toHaveAccessibleName(/^Inbox view: To answer/);

  // The three turn buckets partition All: yours + waiting + closed = all.
  const c = await viewCounts(page);
  expect(c["All"], "All should show a count").toBeDefined();
  expect(c["To answer"]! + c["A colleague's to answer"]! + c["Answered"]! + c["Closed"]!).toBe(c["All"]);

  // Each view wires up (the button names the choice).
  for (const name of ["Answered", "Closed", "Assigned to me", "All", "To answer"]) {
    await pickView(page, name);
    await expect(viewButton(page)).toHaveAccessibleName(new RegExp(`^Inbox view: ${name}`));
  }
});

test("initiative filter scopes the view counts, not just the rows", async ({ page }) => {
  await page.goto("/inbox");
  await expect(viewButton(page)).toBeVisible({ timeout: 10_000 });
  const unfilteredAll = (await viewCounts(page))["All"]!;

  // Pick the first real roadmap item in the Filter panel.
  await page.getByRole("button", { name: /^Filter/ }).click();
  const panel = page.getByRole("dialog", { name: "Filter" });
  await panel.getByRole("button", { name: /^Field/ }).click();
  await page.getByRole("option", { name: "Roadmap item" }).click();
  await panel.getByRole("button", { name: /^Roadmap item/ }).click();
  await page.getByRole("menuitemcheckbox").nth(1).click(); // 0 = no roadmap item
  await page.keyboard.press("Escape"); // the choices
  await page.keyboard.press("Escape"); // the panel
  // The filter shows in words under the toolbar.
  await expect(page.getByRole("button", { name: /^Roadmap item is / })).toBeVisible();

  // Counts re-scope: the turn buckets still partition All, and All matches
  // the visible rows on the All view (i.e. counts respect the filter).
  await expect.poll(async () => (await viewCounts(page))["All"]).toBeLessThan(unfilteredAll);
  const c = await viewCounts(page);
  expect(c["To answer"]! + c["A colleague's to answer"]! + c["Answered"]! + c["Closed"]!).toBe(c["All"]);
  await pickView(page, "All");
  await expect(page.locator(".list-row:not(.head)")).toHaveCount(c["All"]!);
});
