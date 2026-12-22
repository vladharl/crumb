import { test, expect } from "@playwright/test";
import { psql } from "./helpers/mint";
import { SLUG, launcher, openPanel, sendFeedback, startWidgetHost, widgetCustomer } from "./helpers/widget-host";

// At 900px and wider the panel opens as the small menu, and a request, the
// form or one setting slides out to its left. The menu stays where it was.

test.use({ storageState: { cookies: [], origins: [] }, locale: "en-GB", viewport: { width: 1280, height: 860 } });

let host: Awaited<ReturnType<typeof startWidgetHost>>;
test.beforeAll(async ({ baseURL }) => { host = await startWidgetHost(baseURL!); });
test.afterAll(async () => { await host.close(); });

test("the menu opens alone, a request slides out to its left, and reading it clears the launcher", async ({ page, request }) => {
  const c = widgetCustomer("Dana Park");
  const ids: string[] = [];
  for (const title of ["Reports cut off on phones", "Bulk export as CSV"]) {
    const res = await request.post("/api/v1/items", { headers: c.headers, data: { type: "bug", title, body: "Details." } });
    expect(res.status()).toBe(201);
    ids.push((await res.json()).short_id as string);
  }
  psql(
    `INSERT INTO replies (item_id, workspace_user_id, body, internal)
     SELECT i.id, wu.id, 'A fix ships this week.', false
     FROM items i JOIN workspaces w ON w.id = i.workspace_id
     JOIN workspace_users wu ON wu.workspace_id = w.id AND wu.email = 'lina@southbeam.io'
     WHERE w.slug = '${SLUG}' AND i.short_id = '${ids[0]}'`,
  );

  await page.goto(host.url("/app", { "user-jwt": c.jwt }));
  await expect(launcher(page)).toHaveAccessibleName("Feedback, 1 update");
  const dialog = await openPanel(page);

  // The menu alone, with both requests in it.
  const left = dialog.locator(".pane-side");
  const right = dialog.locator(".pane-main");
  await expect(right).toHaveCount(0);
  await expect.poll(async () => (await dialog.boundingBox())!.width).toBe(392);
  const menuX = (await left.boundingBox())!.x;
  await left.locator(`[data-short="${ids[0]}"]`).click();
  await expect(left.locator(`[data-short="${ids[1]}"]`)).toBeVisible();
  await expect(left.locator(`[data-short="${ids[0]}"]`)).toHaveAttribute("aria-current", "true");
  await expect(right).toContainText("A fix ships this week.");
  await expect(right.getByRole("textbox", { name: "Your reply" })).toBeVisible();
  await expect.poll(async () => (await dialog.boundingBox())!.width).toBe(840);
  expect((await left.boundingBox())!.x).toBe(menuX); // it grew to the left
  expect((await right.boundingBox())!.x).toBeLessThan(menuX);

  // Picking the other request swaps the right pane; the list stays put.
  await left.locator(`[data-short="${ids[1]}"]`).click();
  await expect(right).toContainText("Bulk export as CSV");
  await expect(left.locator(`[data-short="${ids[0]}"]`)).toBeVisible();
  await expect(left.locator(`[data-short="${ids[1]}"]`)).toHaveAttribute("aria-current", "true");

  // No FB codes in the rows or the thread.
  await expect(dialog).not.toContainText(ids[0]!);

  // Back slides it shut, onto the row it came from; closed, the news is read.
  await right.getByRole("button", { name: "Back" }).click();
  await expect(right).toHaveCount(0);
  await expect(left.locator(`[data-short="${ids[1]}"]`)).toBeFocused();
  await expect.poll(async () => (await dialog.boundingBox())!.width).toBe(392);
  await page.keyboard.press("Escape");
  await expect(launcher(page)).toHaveAccessibleName("Feedback");
});

test("a customer with nothing sent gets the form, once, and sending it opens the request", async ({ page }) => {
  const c = widgetCustomer("Remy Vale");
  await page.goto(host.url("/app", { "user-jwt": c.jwt }));
  const dialog = await openPanel(page);
  await expect(dialog.getByRole("textbox", { name: "Title" })).toBeFocused();
  await expect(dialog.getByText("Share feedback")).toHaveCount(1);
  await expect(dialog.locator(".pane-main")).toHaveCount(0);
  await expect(dialog.getByRole("tab", { name: "Your feedback" })).toHaveCount(0); // nothing in it yet

  await dialog.getByRole("textbox", { name: "Title" }).fill("Dates ignore my time zone");
  const shortId = await sendFeedback(page, dialog);
  await expect(dialog.locator(".pane-main")).toContainText("will reply here");
  await expect(dialog.locator(`.pane-side [data-short="${shortId}"]`)).toHaveAttribute("aria-current", "true");

  // The form is one click away, and the request stays listed beside it.
  await dialog.getByRole("button", { name: "Share feedback" }).click();
  await expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("");
  await expect(dialog.locator(`.pane-side [data-short="${shortId}"]`)).toBeVisible();
});

test("switching the menu keeps the open detail", async ({ page, request }) => {
  const c = widgetCustomer("Ola Berg");
  const res = await request.post("/api/v1/items", { headers: c.headers, data: { type: "idea", title: "Weekly summary", body: "On Mondays." } });
  const shortId = (await res.json()).short_id as string;
  await page.route("**/api/v1/me*", async (route) => {
    const r = await route.fetch();
    return route.fulfill({ response: r, json: { ...(await r.json()), has_roadmap: true } });
  });
  await page.goto(host.url("/app", { "user-jwt": c.jwt }));
  const dialog = await openPanel(page);
  await dialog.locator(`[data-short="${shortId}"]`).click();
  await dialog.getByRole("textbox", { name: "Your reply" }).fill("Half a reply");
  await dialog.getByRole("tab", { name: "Roadmap" }).click();
  await expect(dialog.getByRole("tab", { name: "Roadmap" })).toBeFocused();
  await expect(dialog.getByRole("textbox", { name: "Your reply" })).toHaveValue("Half a reply");
});
