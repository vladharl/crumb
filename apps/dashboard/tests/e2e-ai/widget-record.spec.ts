import { execFileSync } from "node:child_process";
import { test, expect, type Page } from "@playwright/test";
import { uniqueTag } from "../e2e/helpers/unique";
import { mintWidgetJwt } from "./helpers";

// The customer's side of session record (Cloud, Growth) and the page's errors:
// what they send from the real widget has to show on the request.
const DB = process.env.DATABASE_URL ?? "postgres://crumb:crumb@localhost:5432/crumb";

test.beforeAll(() => {
  execFileSync("psql", [DB, "-c", "UPDATE workspaces SET session_record_enabled = true WHERE slug = 'southbeam'"]);
});

async function openForm(page: Page) {
  const jwt = mintWidgetJwt({ email: "rec@record.test", accountName: "Record Co", name: "Rae Cord" });
  await page.route("**/record-host.html", (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><title>Shop</title><h1>Shop</h1>
      <script src="/widget.js" data-workspace="southbeam" data-user-jwt="${jwt}"></script>`,
  }));
  await page.goto("/record-host.html");
  await page.evaluate(() => (window as unknown as { crumb: { open(): void } }).crumb.open());
  const start = page.locator('[data-act="new"]').first();
  const title = page.locator('input[data-act="title"]');
  await expect(start.or(title).first()).toBeVisible();
  if (!(await title.isVisible())) await start.click();
  await expect(title).toBeVisible();
}

async function send(page: Page): Promise<string> {
  await page.locator('input[data-act="title"]').fill(`Record ${uniqueTag()}`);
  const answer = page.waitForResponse(r => r.url().endsWith("/api/v1/items") && r.request().method() === "POST");
  await page.locator('[data-act="submit"]').click();
  return (await (await answer).json()).short_id as string;
}

test("every type of feedback offers the recording, and an idea's recording shows on it", async ({ page }) => {
  const chunks: string[] = [];
  page.on("request", r => { if (r.url().includes("/replay-sessions/")) chunks.push(r.url()); });
  await openForm(page);
  const record = page.getByRole("switch", { name: "Record my session" });
  for (const type of ["bug", "question", "idea"]) {
    await page.locator(`[data-act="type"][data-type="${type}"]`).click();
    await expect(record).toBeVisible();
    await expect(record).not.toBeChecked();
  }
  expect(chunks).toEqual([]); // nothing leaves before they turn it on
  await record.click();
  await expect(record).toBeChecked();
  const shortId = await send(page);
  await page.goto(`/thread/${shortId}`);
  await expect(page.getByText("Session replay").first()).toBeVisible();
});

test("a bug report shows the page's errors, or says there were none", async ({ page }) => {
  await openForm(page);
  await page.locator('[data-act="type"][data-type="bug"]').click();
  const clean = await send(page);

  await openForm(page);
  await page.evaluate(() => console.error("Cart total is NaN"));
  await page.locator('[data-act="type"][data-type="bug"]').click();
  const broken = await send(page);

  // The teammate keeps "All details" open.
  await page.addInitScript(() => localStorage.setItem("crumb-all-details", "1"));
  await page.goto(`/thread/${clean}`);
  await expect(page.getByText("No errors on the page")).toBeVisible();
  await page.goto(`/thread/${broken}`);
  await page.getByText("1 recent error on the page").click();
  await expect(page.getByText("Cart total is NaN")).toBeVisible();
});
