import { test, expect } from "@playwright/test";
import { submitWidgetItem } from "./helpers";
import { uniqueTag } from "../e2e/helpers/unique";

// "Ask your feedback" (#5). Submit an embedded item, then ask a question — the
// stub answer echoes a [FB-N] citation from the retrieved context, which the UI
// renders as a clickable source chip.

test("Ask returns a cited answer", async ({ page, request }) => {
  const tag = uniqueTag();
  await submitWidgetItem(request, {
    email: `cara+${tag}@acme.co`, accountName: "Acme Co", name: "Cara",
    type: "idea", title: `Bulk CSV export before renewal ${tag}`,
    body: "Enterprise wants bulk CSV export before renewing.",
  });
  // Let the embedding land so retrieval has something to cite.
  await new Promise((r) => setTimeout(r, 3000));

  await page.goto("/ask");
  await page.getByPlaceholder("Ask a question").fill("What do enterprise accounts want before renewal?");
  await page.getByRole("button", { name: /^Ask$/ }).click();

  // A citation chip (FB-N) appears in the answer.
  await expect(page.getByText(/FB-\d+/).first()).toBeVisible({ timeout: 30_000 });
});

test("A long question wraps in the box on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/ask");
  const box = page.getByPlaceholder("Ask a question");
  const oneLine = (await box.boundingBox())!.height;
  await box.fill("What do customers ask for most?");
  await expect.poll(async () => (await box.boundingBox())!.height).toBeGreaterThan(oneLine);
  expect(await box.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
});
