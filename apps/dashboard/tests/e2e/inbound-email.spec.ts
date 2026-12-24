import { test, expect } from "@playwright/test";
import { createHmac } from "node:crypto";
import { uniqueTag } from "./helpers/unique";

// Forwarded-email → pending capture → confirm → item. Runs at self_host tier
// (admin signed-in via the default storageState). CRUMB_INBOUND_SECRET +
// CRUMB_WEBHOOK_ALLOW_ANY are set by the webServer env in playwright.config.ts.

const SECRET = "e2e-inbound";

function inboxToken(slug: string): string {
  const mac = createHmac("sha256", SECRET).update(slug.toLowerCase()).digest().subarray(0, 16);
  return mac.toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

test("forwarded email creates a pending capture you can confirm", async ({ page, request }) => {
  const tag = uniqueTag();
  const body = `Please add CSV export ${tag}.`;
  const addr = `inbox+southbeam.${inboxToken("southbeam")}@crumb.test`;

  const resp = await request.post("/api/v1/inbound/email", {
    headers: { "content-type": "application/json", authorization: `Bearer ${SECRET}` },
    data: {
      to: addr,
      from: `Casey <casey+${tag}@acme.co>`,
      subject: `Feature request ${tag}`,
      text: `${body}\nOn Mon, someone wrote:\n> quoted history ${tag}`,
    },
  });
  expect(resp.ok()).toBeTruthy();
  expect((await resp.json()).ok).toBe(true);

  // Captures now surface in the Inbox behind the "Not a request yet" tile (the standalone
  // /captures page was retired), with the quoted tail stripped.
  await page.goto("/inbox");
  await page.getByRole("button", { name: /^Not a request yet/ }).click();
  const card = page.locator(".card", { hasText: "Not a request yet ·" });
  await expect(card.getByText(body).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(`quoted history ${tag}`)).toHaveCount(0);

  // Map to a seeded account via the inline picker and create the item.
  await card.getByRole("button", { name: "Customer" }).click();
  await page.getByPlaceholder("Search…").fill("Acme Co");
  await page.getByRole("option", { name: "Acme Co" }).click();
  await card.getByRole("button", { name: /Create request/i }).click();

  // The capture leaves the triage list once accepted.
  await expect(card.getByText(body)).toHaveCount(0, { timeout: 15_000 });
});

test("inbound email with a bad token is rejected", async ({ request }) => {
  const resp = await request.post("/api/v1/inbound/email", {
    headers: { "content-type": "application/json", authorization: `Bearer ${SECRET}` },
    data: { to: "inbox+southbeam.badtoken@crumb.test", from: "x@y.com", text: "hi" },
  });
  expect(resp.status()).toBe(403);
});

test("a screenshot on a forwarded email shows before and after it becomes a request", async ({ page, request }) => {
  const tag = uniqueTag();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  const resp = await request.post("/api/v1/inbound/email", {
    headers: { authorization: `Bearer ${SECRET}` },
    data: {
      to: `inbox+southbeam.${inboxToken("southbeam")}@crumb.test`, from: `Casey <casey+${tag}@acme.co>`, subject: `Broken ${tag}`, text: `Look ${tag}`,
      attachments: [
        { filename: `shot-${tag}.png`, content_type: "image/png", content: png.toString("base64") },
        { filename: "setup.exe", content_type: "application/x-msdownload", content: "TVo=" },
      ],
    },
  });
  expect(resp.ok()).toBeTruthy();

  await page.goto("/inbox");
  await page.getByRole("button", { name: /^Not a request yet/ }).click();
  const card = page.locator(".card", { hasText: "Not a request yet ·" });
  const link = card.getByRole("link", { name: `shot-${tag}.png` });
  await expect(link).toBeVisible({ timeout: 15_000 });
  await expect(card.getByText("Not attached: setup.exe (file type not supported)").first()).toBeVisible();
  const href = (await link.getAttribute("href"))!;
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/inbox.png` });
  const got = await page.request.get(href);
  expect((await got.body()).equals(png)).toBe(true);
  // Nobody outside the workspace opens it.
  expect((await request.fetch(href, { headers: { cookie: "" } })).status()).not.toBe(200);

  const row = card.locator("div", { has: page.getByRole("link", { name: `shot-${tag}.png` }) }).last().locator("..");
  await row.getByRole("button", { name: "Customer" }).click();
  await page.getByPlaceholder("Search…").fill("Acme Co");
  await page.getByRole("option", { name: "Acme Co" }).click();
  await row.getByRole("button", { name: /Create request/i }).click();
  await expect(link).toHaveCount(0, { timeout: 15_000 });

  await page.getByRole("link", { name: new RegExp(`Broken ${tag}`) }).first().click();
  await expect(page.getByRole("link", { name: new RegExp(`shot-${tag}.png`) })).toBeVisible({ timeout: 15_000 });
});
