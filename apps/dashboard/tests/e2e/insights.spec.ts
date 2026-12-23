import { test, expect } from "@playwright/test";

test("insights renders KPIs and the trend from seeded data", async ({ page }) => {
  await page.goto("/insights");

  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();

  // KPI labels are static chrome; values come from SQL over the seed.
  await expect(page.getByText("Median time to outcome")).toBeVisible();
  await expect(page.getByText("Open requests", { exact: true })).toBeVisible();
  await expect(page.getByText("ARR with open requests", { exact: true })).toBeVisible();
  await expect(page.getByText("Median first reply")).toBeVisible();
  await expect(page.getByText("Requests over time").first()).toBeVisible({ timeout: 10_000 });

  // QBR + CSV export live in the More menu.
  await page.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: /QBR report/i })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /Export this view/i })).toBeVisible();
});

test("the loop section shows the status breakdown", async ({ page }) => {
  await page.goto("/insights?v=loop");
  await expect(page.getByText("Status breakdown").first()).toBeVisible({ timeout: 10_000 });
});

test("a KPI drills down to the requests behind it", async ({ page }) => {
  await page.goto("/insights/requests?m=open");
  await expect(page.getByRole("link", { name: /Insights/ }).first()).toBeVisible();
});

test("the Reports link on Why we said no opens the loop report", async ({ page }) => {
  await page.goto("/insights/decisions");
  await page.getByRole("main").getByRole("link", { name: "Reports", exact: true }).click();
  await expect(page).toHaveURL(/\/insights\?v=loop$/);
  await expect(page.getByRole("heading", { name: "How fast we answer", exact: true })).toBeVisible();
});
