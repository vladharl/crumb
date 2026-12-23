import { test, expect } from "@playwright/test";
import { submitWidgetItem } from "./helpers";
import { uniqueTag } from "../e2e/helpers/unique";

// Auto-triage (#3) writes severity/sentiment + a suggested assignee at capture.
// Cloud tier + the AI stub (deterministic). Triage is fire-and-forget, so we
// reload /inbox until the badge renders.

test("auto-triage badges + accept the suggested assignee", async ({ page, request }) => {
  const tag = uniqueTag();
  // "broken" makes the stub return severity "high". The row names only high and
  // critical, so a medium one would show nothing.
  const title = `Add a CSV export option ${tag}`;
  await submitWidgetItem(request, { email: `casey+${tag}@acme.co`, accountName: "Acme Co", name: "Casey", type: "idea", title, body: "The current export is broken for us." });

  await expect(async () => {
    await page.goto("/inbox");
    await expect(page.locator(".list-row", { hasText: title }).getByText("High severity")).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 45_000 });

  // The AI-suggested assignee chip is present; accepting it assigns the item
  // (router.refresh removes the chip). Under load the server-rendered chip can
  // show before the page hydrates, and that click does nothing, so try again.
  const chip = page.locator(".list-row", { hasText: title }).getByRole("button", { name: /Assign to/i });
  await expect(chip).toBeVisible();
  await expect(async () => {
    if (await chip.count()) await chip.click({ timeout: 2000 });
    await expect(chip).toHaveCount(0, { timeout: 5000 });
  }).toPass({ timeout: 20_000 });
});
