import { execFileSync } from "node:child_process";
import { test, expect, type Page } from "@playwright/test";
import { uniqueTag } from "../e2e/helpers/unique";
import { mintWidgetJwt } from "./helpers";

// The customer's side of session record (Cloud, Growth) and the page's errors:
// what they send from the real widget has to show on the request.
const DB = process.env.DATABASE_URL ?? "postgres://crumb:crumb@localhost:5432/crumb";

// The site is a stand-in at shop.test; Chromium won't let one load a script
// from localhost otherwise.
test.use({ launchOptions: { args: ["--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests"] } });

test.beforeAll(() => {
  execFileSync("psql", [DB, "-c", "UPDATE workspaces SET session_record_enabled = true WHERE slug = 'southbeam'"]);
});

async function openForm(page: Page, baseURL: string) {
  const jwt = mintWidgetJwt({ email: "rec@record.test", accountName: "Record Co", name: "Rae Cord" });
  // The customer's site: its own origin, with a page that logs a few things.
  await page.route("http://shop.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/cart") return route.fulfill({ status: 500, body: "no" });
    if (path !== "/") return route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><title>Shop</title><h1>Shop</h1>
        <script>fetch("/api/early")</script>
        <script src="${baseURL}/widget.js" data-workspace="southbeam" data-user-jwt="${jwt}"></script>`,
    });
  });
  await page.goto("http://shop.test/");
  await page.evaluate(() => (window as unknown as { crumb: { open(): void } }).crumb.open());
  const start = page.locator('[data-act="new"]').first();
  const title = page.locator('input[data-act="title"]');
  // With no requests yet, the list turns into the form when it lands, which can
  // take the start button away in the middle of the click.
  await expect(async () => {
    if (!(await title.isVisible())) await start.click({ timeout: 1000 });
    await expect(title).toBeVisible({ timeout: 1000 });
  }).toPass();
}

async function send(page: Page): Promise<string> {
  await page.locator('input[data-act="title"]').fill(`Record ${uniqueTag()}`);
  const answer = page.waitForResponse(r => r.url().endsWith("/api/v1/items") && r.request().method() === "POST");
  await page.locator('[data-act="submit"]').click();
  return (await (await answer).json()).short_id as string;
}

test("every type of feedback offers the recording, and an idea's recording shows on it", async ({ page, baseURL }) => {
  const chunks: string[] = [];
  page.on("request", r => { if (r.url().includes("/replay-sessions/")) chunks.push(r.url()); });
  await openForm(page, baseURL!);
  // The recorder is a second bundle; it buffers from when it lands.
  await page.waitForFunction(() => "__crumbRecord__" in window);
  await page.waitForTimeout(300);
  await page.evaluate(async () => {
    await fetch("/api/order", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer t0psecret" }, body: JSON.stringify({ bread: "baguette", password: "hunter2" }) });
    await fetch(new Request("/api/copy", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "from a Request" }));
    await new Promise<void>(done => {
      const x = new XMLHttpRequest();
      x.open("PUT", "/api/cart/1");
      x.setRequestHeader("X-Shop", "tiny");
      x.onloadend = () => done();
      x.send("qty=2&token=s3cret");
    });
  });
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

  // Every request opens to what was sent and what came back.
  const network = page.getByRole("region", { name: "Network" });
  await expect(async () => { // a click before the page is ready is lost
    await page.getByRole("button", { name: "Watch replay" }).click({ timeout: 1000 });
    await expect(page.getByRole("dialog", { name: "Session replay" })).toBeVisible({ timeout: 1000 });
  }).toPass();
  await expect(network).toBeVisible({ timeout: 15_000 });
  await expect(network.locator("li[data-lit]").first()).toBeVisible();
  await network.getByRole("button", { name: /\/api\/order/ }).click();
  await expect(network).toContainText("http://shop.test/api/order");
  await expect(network).toContainText('"bread": "baguette"');
  await expect(network).toContainText("authorization: [redacted]");
  await expect(network).toContainText('"ok": true');
  await expect(network).toContainText("content-type: application/json");
  await network.getByRole("button", { name: /\/api\/copy/ }).click();
  await expect(network).toContainText("from a Request");
  await network.getByRole("button", { name: /\/api\/cart\/1/ }).click();
  await expect(network).toContainText("X-Shop: tiny");
  await expect(network).toContainText("qty=2&token=[redacted]");
  await expect(network).not.toContainText(/hunter2|t0psecret|s3cret/);
});

test("a yes to a recording without request contents doesn't cover one with them", async ({ page, baseURL }) => {
  const record = page.getByRole("switch", { name: "Record my session" });
  await openForm(page, baseURL!);
  await record.click();
  await openForm(page, baseURL!);
  await expect(record).toBeChecked(); // the same tab remembers it

  // The answer an earlier widget stored, when the form said "not their contents".
  await page.evaluate(() => {
    const key = "crumb_replay_consent";
    const now = sessionStorage.getItem(key)!;
    if (!now.startsWith("on+contents:")) throw new Error(`unexpected choice ${now}`);
    sessionStorage.setItem(key, now.replace("on+contents:", "on:"));
  });
  await page.goto("about:blank"); // the recording so far has gone out
  const chunks: string[] = [];
  page.on("request", r => { if (r.url().includes("/replay-sessions/")) chunks.push(r.url()); });
  await openForm(page, baseURL!);
  await page.waitForFunction(() => "__crumbRecord__" in window);
  await expect(record).not.toBeChecked();
  await page.waitForTimeout(6000); // longer than the recorder waits to send
  expect(chunks).toEqual([]);
  await record.click();
  await expect(record).toBeChecked();
  await expect.poll(() => chunks.length, { timeout: 10_000 }).toBeGreaterThan(0);
});

test("an idea carries the page's console, network and errors, without the secrets", async ({ page, baseURL }) => {
  await openForm(page, baseURL!);
  await page.evaluate(async () => {
    console.log("Cart loaded", { items: 2, password: "hunter2" });
    console.warn("Slow answer for ana@acme.com");
    await fetch("/api/cart?token=s3cret&page=2");
    await new Promise<void>(done => {
      const x = new XMLHttpRequest();
      x.open("POST", "/api/search");
      x.onloadend = () => done();
      x.send("q=baguette");
    });
    setTimeout(() => { throw new Error("Cart total is NaN"); });
    await new Promise(r => setTimeout(r, 50));
  });
  const shortId = await send(page);

  await page.goto(`/thread/${shortId}`);
  const logs = page.getByRole("list", { name: "Page logs" });
  await expect(logs).toContainText('Cart loaded {"items": 2, "password": [redacted]}');
  await expect(logs).toContainText("Slow answer for [email]");
  await expect(logs).toContainText("GET http://shop.test/api/cart?token=[redacted]&page=2 500");
  await expect(logs).toContainText("POST http://shop.test/api/search 200");
  await expect(logs).toContainText("FETCH http://shop.test/api/early"); // sent before the widget loaded
  await expect(logs).toContainText("Error: Cart total is NaN");
  await expect(logs).not.toContainText(/hunter2|s3cret|ana@|baguette|widget\.js|\/api\/v1\//);

  await expect(async () => { // a click before the page is ready is lost
    await page.getByRole("button", { name: /^Show logs/ }).click();
    await page.getByRole("option", { name: "Errors · 2" }).click({ timeout: 1000 });
  }).toPass();
  await expect(logs.getByRole("listitem")).toHaveCount(2);
});

test("health information protection keeps logs, recordings and query strings out", async ({ request }) => {
  const sql = (q: string) => execFileSync("psql", [DB, "-tAc", q], { encoding: "utf8" }).trim();
  const was = sql("SELECT coalesce(array_to_string(redact_kinds, ','), '') || '|' || enterprise FROM workspaces WHERE slug = 'southbeam'").split("|");
  const headers = { authorization: `Bearer ${mintWidgetJwt({ email: "phi@record.test", accountName: "Record Co" })}` };
  sql("UPDATE workspaces SET enterprise = true, redact_kinds = '{phi}' WHERE slug = 'southbeam'");
  try {
    const me = await (await request.get("/api/v1/me", { headers })).json();
    expect(me.workspace).toMatchObject({ session_record_enabled: false, logs_off: true });
    const res = await request.post("/api/v1/items", { headers, data: {
      type: "bug", title: `Record ${uniqueTag()}`,
      context: { page_url: "https://clinic.test/chart?patient=77", errors: [{ t: "", kind: "error", msg: "Maria" }] },
      logs: [{ t: new Date().toISOString(), kind: "console", msg: "patient Maria Lopez" }],
    } });
    const { id } = await res.json();
    expect(sql(`SELECT count(*) FROM item_logs WHERE item_id = '${id}'`)).toBe("0");
    expect(JSON.parse(sql(`SELECT context FROM items WHERE id = '${id}'`))).toEqual({ page_url: "https://clinic.test/chart" });
  } finally {
    sql(`UPDATE workspaces SET enterprise = ${was[1]}, redact_kinds = '{${was[0]}}' WHERE slug = 'southbeam'`);
  }
});
