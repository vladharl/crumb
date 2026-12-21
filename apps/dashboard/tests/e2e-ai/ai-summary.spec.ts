import { test, expect } from "@playwright/test";
import { submitWidgetItem } from "./helpers";
import { uniqueTag } from "../e2e/helpers/unique";

// AI summary with citations (lib/ai/summarize.ts): every point links real
// requests, and a point the model backs with an id that isn't on the account
// is dropped.

test("summarizes an account with links to its requests", async ({ page, request }) => {
  const tag = uniqueTag();
  const account = `Summary Co ${tag}`;
  const a = await submitWidgetItem(request, { email: `a+${tag}@summary${tag}.co`, accountName: account, type: "idea", title: `CSV export ${tag}` });
  await submitWidgetItem(request, { email: `b+${tag}@summary${tag}.co`, accountName: account, type: "idea", title: `PDF export ${tag}` });

  await page.goto("/accounts");
  await page.getByRole("link", { name: account }).first().click();
  const card = page.locator(".card", { hasText: "What customers asked" });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Summarize" }).click();
  await expect(card.getByText("Export to CSV.")).toBeVisible({ timeout: 20_000 });
  await expect(card.getByRole("link", { name: a })).toHaveAttribute("href", `/thread/${a}`);
  await expect(card.getByText("FB-999999")).toHaveCount(0);
  await expect(card.getByText("Invented point.")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Refresh" })).toBeVisible();
});
