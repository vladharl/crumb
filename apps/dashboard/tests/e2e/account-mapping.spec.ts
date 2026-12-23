import { test, expect } from "@playwright/test";
import { uniqueTag } from "./helpers/unique";

test("can add an account and it appears in the list", async ({ page }) => {
  await page.goto("/settings/account-mapping");

  const name = `E2E Co ${Date.now()}`;
  await page.getByPlaceholder(/New account name/i).fill(name);
  await page.getByRole("button", { name: /Add customer/i }).click();

  // The panel calls router.refresh(); the new account row streams in.
  await expect(page.getByText(name, { exact: true })).toBeVisible({ timeout: 10_000 });
});

test("CSV export returns a text/csv download", async ({ page }) => {
  const res = await page.request.get("/settings/account-mapping/export");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("text/csv");
  expect(res.headers()["content-disposition"]).toContain("attachment");
  const body = await res.text();
  expect(body.split("\n")[0]).toBe("account_name,email,name");
});

test("imports requests from another tool's CSV export", async ({ page }) => {
  await page.goto("/settings/account-mapping");
  const stamp = uniqueTag();
  const csv = `Title,Details,Author Email,Company,Status,Votes\nE2E import ${stamp},From Canny,e2e-${stamp}@import-test.example,Import Co ${stamp},planned,4\n`;
  await page.locator('input[type=file]').nth(1).setInputFiles({ name: "canny.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByText(/Imported 1 request\(s\) and 1 new account\(s\)/)).toBeVisible({ timeout: 15_000 });
  await page.goto("/inbox");
  await expect(page.getByText(`E2E import ${stamp}`).first()).toBeVisible({ timeout: 15_000 });
});
