import { test, expect } from "@playwright/test";
import { firstShortId } from "./helpers/inbox-view";
import { mintWidgetJwt, psql } from "./helpers/mint";
import { uniqueTag } from "./helpers/unique";

// What somebody typed stays when the connection drops, when they leave the page
// before sending, and when another tab saved meanwhile. And a link with a part
// missing or doubled opens a page, not an error.

const composer = (page: import("@playwright/test").Page) => page.getByPlaceholder(/reply|message|type/i).first();

test("a save without a connection keeps the form and says so", async ({ page, context }) => {
  await page.goto("/inbox");
  await firstShortId(page);
  await page.getByRole("button", { name: "Compose", exact: true }).first().click();
  const fields = page.getByRole("dialog").locator("input, textarea");
  const typed = ["Offline Co", "zed@offline.example", "Zed", "A title I typed", "A body I typed"];
  for (const [i, v] of typed.entries()) await fields.nth(i).fill(v);

  await context.setOffline(true);
  await page.getByRole("dialog").getByRole("button", { name: /create|add|save/i }).last().click();
  await expect(page.getByRole("alert").filter({ hasText: "Crumb didn't answer" })).toBeVisible();
  await expect(fields.nth(4)).toHaveValue("A body I typed");
  await context.setOffline(false);
});

test("an unsent reply is there after leaving, as the kind it was", async ({ page }) => {
  await page.goto("/inbox");
  const shortId = await firstShortId(page);
  await page.goto(`/thread/${shortId}`);
  const text = `half a reply ${uniqueTag()}`;
  await composer(page).fill(text);
  await page.getByRole("link", { name: /Inbox/ }).first().click();
  await expect(page).toHaveURL(/\/inbox/);
  await page.goBack();
  await expect(composer(page)).toHaveValue(text);
  await page.reload();
  await expect(composer(page)).toHaveValue(text);
  await composer(page).fill("");
  await page.reload();
  await expect(composer(page)).toHaveValue("");
});

test("a map edit is saved when you leave at once, and a second tab's area stays", async ({ page, context }) => {
  const count = (name: string) => psql(`SELECT count(*) FROM product_areas a JOIN workspaces w ON w.id = a.workspace_id WHERE w.slug = 'southbeam' AND a.name = '${name}'`);
  const [one, two] = [`Tab one ${uniqueTag()}`, `Tab two ${uniqueTag()}`];
  const other = await context.newPage();
  await page.goto("/areas/edit");
  await other.goto("/areas/edit");
  const add = async (p: typeof page, name: string) => {
    const box = p.locator("main input").first();
    await expect(async () => { await box.press("End"); await box.press("Enter"); await expect(p.locator("main input").nth(1)).toBeFocused({ timeout: 500 }); }).toPass();
    await p.keyboard.type(name);
  };
  await add(page, one);
  await expect.poll(() => count(one)).toBe("1");
  await add(other, two);
  await other.getByRole("link", { name: /Home/ }).first().click();
  await expect.poll(() => count(two)).toBe("1");
  expect(count(one)).toBe("1");
  psql(`DELETE FROM product_areas a USING workspaces w WHERE w.id = a.workspace_id AND w.slug = 'southbeam' AND a.name IN ('${one}', '${two}')`);
});

test("links with a part missing, doubled or cut open a page", async ({ page }) => {
  for (const path of ["/insights/requests", "/insights/requests?m=constructor", "/areas?s=open&s=planned", "/settings/security-log?before=99999999999999999999", "/signals?q=%00"]) {
    expect((await page.goto(path))?.status(), path).toBe(200);
    await expect(page.getByText("This page didn't load"), path).toHaveCount(0);
  }
  expect((await page.goto("/thread/%E0%A4%A"))?.status()).toBe(404);
});

test("feedback with a cut emoji or an unreadable character still arrives", async ({ request }) => {
  const tag = uniqueTag();
  const res = await request.post("/api/v1/items", {
    headers: { authorization: `Bearer ${mintWidgetJwt("southbeam", { sub: `emi+${tag}@example.com`, name: "Emi", account_name: "E2E Emoji Co" })}`, "content-type": "application/json" },
    data: JSON.stringify({ type: "idea", title: `Emoji ${tag} \0`, body: "Hello", context: { page_title: "x".repeat(5) + "\ud83d", url: "https://example.com/" } }),
  });
  expect(res.status()).toBe(201);
});
