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
  await expect(page.getByRole("link", { name: /Back to Reports/ }).first()).toBeVisible();
});

test("the report menu on Decisions opens the loop report", async ({ page }) => {
  await page.goto("/insights/decisions");
  await page.locator(".room-pick summary").click();
  await page.getByRole("group", { name: "Reports" }).getByRole("link", { name: "How fast we answer" }).click();
  await expect(page).toHaveURL(/\/insights\?v=loop$/);
  await expect(page.getByRole("heading", { name: "How fast we answer", exact: true })).toBeVisible();
});

test("a column's requests can be opened with the mouse", async ({ page }) => {
  await page.goto("/insights?v=themes&t=12m");
  const columns = page.getByRole("button", { name: /: [1-9]\d* requests$/ });
  await expect(columns.first()).toBeVisible({ timeout: 15_000 });
  for (const column of [columns.first(), columns.last()]) {
    const link = page.getByRole("link", { name: "See these requests" });
    // The report streams in, so the first columns can still be swapped for the live ones.
    await expect(async () => {
      await column.hover({ timeout: 1000 });
      await expect(link).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    const [c, l] = [(await column.boundingBox())!, (await link.boundingBox())!];
    // A real path: small steps from the column to the link, over what lies between.
    await page.mouse.move(c.x + c.width / 2, c.y + c.height - 4);
    const href = await link.getAttribute("href");
    await page.mouse.move(l.x + l.width / 2, l.y + l.height / 2, { steps: 25 });
    await expect(link).toHaveAttribute("href", href!);
  }
  await page.mouse.down();
  await page.mouse.up();
  await expect(page).toHaveURL(/\/insights\/requests\?/);
});
