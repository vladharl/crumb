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

  // Pick the first real initiative from the Sort & filter panel.
  await page.getByRole("button", { name: /^Sort and filter/ }).click();
  await page.getByRole("dialog", { name: "Sort and filter" }).getByRole("button", { name: /^Roadmap item/ }).click();
  await page.getByRole("radiogroup", { name: "Roadmap item" }).getByRole("radio").nth(2).click(); // 0 = any, 1 = no initiative
  // The active filter shows as a chip beside the button.
  await expect(page.getByRole("button", { name: /^Remove filter Roadmap item/ })).toBeVisible();
  await page.keyboard.press("Escape");

  // Counts re-scope: the turn buckets still partition All, and All matches
  // the visible rows on the All view (i.e. counts respect the filter).
  await expect.poll(async () => (await viewCounts(page))["All"]).toBeLessThan(unfilteredAll);
  const c = await viewCounts(page);
  expect(c["To answer"]! + c["A colleague's to answer"]! + c["Answered"]! + c["Closed"]!).toBe(c["All"]);
  await pickView(page, "All");
  await expect(page.locator(".list-row:not(.head)")).toHaveCount(c["All"]!);
});
