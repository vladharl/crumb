import { test, expect } from "@playwright/test";
import { submitWidgetItem } from "./helpers";
import { uniqueTag } from "../e2e/helpers/unique";

// Churn-risk (#6): a frustrated item (the stub returns sentiment -0.7 / high
// severity for negative wording) pushes its account into the Insights
// "Customers at risk" card. Fire-and-forget triage → poll by reloading.

test("a negative item surfaces its account in the at-risk card", async ({ page, request }) => {
  const tag = uniqueTag();
  await submitWidgetItem(request, {
    email: `irate+${tag}@acme.co`, accountName: "Acme Co", name: "Irate",
    type: "bug", title: `Export is broken and we are frustrated ${tag}`,
    body: "This is terrible — totally unusable. We may cancel.",
  });

  await expect(async () => {
    await page.goto("/insights?v=revenue"); // the at-risk card lives in Revenue since the redesign
    const card = page.locator(".card", { hasText: "Customers at risk" });
    await expect(card).toBeVisible({ timeout: 3000 });
    await expect(card.getByText("Acme Co")).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 45_000 });
});
