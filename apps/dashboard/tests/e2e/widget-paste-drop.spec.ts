import { test, expect, type Locator, type Page } from "@playwright/test";
import { openPanel, sendFeedback, startWidgetHost, widgetCustomer, SLUG } from "./helpers/widget-host";
import { psql } from "./helpers/mint";

// A screenshot pasted, or files dropped, on the widget attach to the open
// composer: the form for a new request, or the reply box under one.

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 760, height: 900 } });

let host: Awaited<ReturnType<typeof startWidgetHost>>;
test.beforeAll(async ({ baseURL }) => { host = await startWidgetHost(baseURL!); });
test.afterAll(async () => { await host.close(); });

type Sent = { files: string[]; text?: string };

// Fires the event on the panel, as the browser does. (Not on a field: loading
// data redraws those, and an event on a replaced one is lost.) True when the
// page let it through.
const fire = (on: Locator, type: "paste" | "dragover" | "drop", sent: Sent) => on.evaluate((el, { type, files, text }) => {
  const dt = new DataTransfer();
  for (const f of files) dt.items.add(new File([new Uint8Array([1, 2, 3])], f, { type: f.endsWith(".png") ? "image/png" : "application/x-msdownload" }));
  if (text) dt.setData("text/plain", text);
  const init = { bubbles: true, cancelable: true, composed: true };
  return el.dispatchEvent(type === "paste"
    ? new ClipboardEvent(type, { ...init, clipboardData: dt })
    : new DragEvent(type, { ...init, dataTransfer: dt }));
}, { type, ...sent });

const chip = (d: Locator, name: string) => d.getByRole("button", { name: `Remove ${name}` });

async function form(page: Page, who: string) {
  await page.goto(host.url("/", { "user-jwt": widgetCustomer(who).jwt }));
  await page.evaluate(() => {
    const w = window as unknown as { seen: number };
    w.seen = 0;
    for (const t of ["paste", "drop"]) document.addEventListener(t, () => { w.seen++; });
  });
  return openPanel(page);
}

test("pasted and dropped files go out with a new request, and with a reply", async ({ page }) => {
  const d = await form(page, "Nia Cole");
  const details = d.getByRole("textbox", { name: /^Details/ });
  await d.getByRole("textbox", { name: "Title" }).fill("Chart is blank");
  await details.fill("See picture.");

  expect(await fire(d, "paste", { files: ["image.png"] })).toBe(false);
  await expect(chip(d, "image.png")).toBeVisible();
  await expect(details).toHaveValue("See picture.");

  await fire(d, "dragover", { files: ["a.png"] });
  await expect(d).toHaveClass(/dropping/);
  await fire(d, "drop", { files: ["a.png", "bad.exe", "b.png"] });
  await expect(d).not.toHaveClass(/dropping/);
  await expect(chip(d, "b.png")).toBeVisible();
  await expect(chip(d, "a.png")).toBeVisible();
  await expect(d.getByText("That file type isn’t supported.")).toBeVisible();
  // The page around the widget never saw them.
  expect(await page.evaluate(() => (window as unknown as { seen: number }).seen)).toBe(0);

  const shortId = await sendFeedback(page, d);
  await fire(d, "paste", { files: ["later.png"] });
  await expect(chip(d, "later.png")).toBeVisible();
  await d.getByRole("button", { name: "Send", exact: true }).click();
  await expect(chip(d, "later.png")).toHaveCount(0);

  const rows = () => psql(
    `SELECT string_agg(a.filename, ',' ORDER BY a.filename) FROM attachments a JOIN replies r ON r.id = a.reply_id
     JOIN items i ON i.id = r.item_id JOIN workspaces w ON w.id = i.workspace_id
     WHERE w.slug = '${SLUG}' AND i.short_id = '${shortId}' GROUP BY r.id, r.created_at ORDER BY r.created_at`).split("\n");
  await expect.poll(rows).toEqual(["a.png,b.png,image.png", "later.png"]);
});

test("copied text pastes as text, and a drop where nothing takes files doesn't leave the page", async ({ page }) => {
  const d = await form(page, "Omar Diaz");
  const details = d.getByRole("textbox", { name: /^Details/ });
  expect(await fire(d, "paste", { files: ["cells.png"], text: "A1\tB1" })).toBe(true);
  await expect(chip(d, "cells.png")).toHaveCount(0);

  await d.getByRole("tab", { name: "Roadmap" }).click();
  await expect(details).toHaveCount(0);
  expect(await fire(d, "drop", { files: ["x.png"] })).toBe(false);
  await expect(d.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
});
