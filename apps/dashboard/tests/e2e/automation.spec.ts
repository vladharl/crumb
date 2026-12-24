import { test, expect, type Page } from "@playwright/test";
import { uniqueTag } from "./helpers/unique";
import { psql } from "./helpers/mint";

// The Automation room: who gets what, reply times, alerts and what Crumb did.
// Old addresses still open the right page.

async function pick(page: Page, scope: ReturnType<Page["locator"]> | Page, label: string, option: string) {
  await scope.getByRole("button", { name: new RegExp(`^${label}(:|$)`) }).first().click();
  await page.getByRole("option", { name: option, exact: true }).or(page.getByRole("menuitemcheckbox", { name: option, exact: true })).first().click();
}

test("old addresses land in the room", async ({ page }) => {
  await page.goto("/settings/workflow");
  await expect(page).toHaveURL(/\/automation$/);
  await page.goto("/signals/alerts");
  await expect(page).toHaveURL(/\/automation\/alerts$/);
  await expect(page.locator("aside.side").getByRole("link", { name: /^Automation/ })).toHaveAttribute("aria-current", "page");
});

test("a team, its reply time and a rule that sends requests to it", async ({ page }) => {
  const team = `Team ${uniqueTag()}`;
  await page.goto("/automation/reply-times");
  await page.waitForLoadState("networkidle"); // text typed before hydration is lost
  await page.getByPlaceholder("New team").fill(team);
  await page.getByRole("button", { name: "Add team" }).click();
  const row = page.getByRole("group", { name: team, exact: true });
  await pick(page, row, "Answer within", "4 hours");
  await expect(row.getByRole("button", { name: "Answer within: 4 hours" })).toBeVisible();
  await page.reload();
  await expect(row.getByRole("button", { name: "Answer within: 4 hours" })).toBeVisible();

  await page.getByRole("navigation", { name: "Automation" }).getByRole("link", { name: "Who gets what" }).click();
  await page.getByRole("link", { name: "Add rule" }).click();
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await page.getByLabel("and mentions").fill("zebra crossing");
  await pick(page, page, "Team", team);
  await expect(page.getByLabel("and call this rule")).toHaveValue(`Zebra crossing to ${team}`);
  await save.click();
  await expect(page).toHaveURL(/\/automation$/);
  const rule = page.getByRole("link", { name: "Requests that mention zebra crossing" });
  await expect(rule).toBeVisible();

  await rule.click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/automation$/);
  await expect(rule).toHaveCount(0);
  await page.goto("/automation/reply-times");
  await row.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Delete" }).click();
  await expect(row).toHaveCount(0);
});

test("the counts in the sidebar line up", async ({ page }) => {
  // A tool that lost its access gives Settings a count, beside the inbox's.
  psql(`UPDATE workspaces SET integration_alerts = '{"linear":{"at":"${new Date().toISOString()}"}}' WHERE slug = 'southbeam'`);
  await page.goto("/home");
  const counts = page.locator("aside.side .side-item .needs-count");
  await expect(counts.first()).toBeVisible();
  const centers = await counts.evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return r.left + r.width / 2; }));
  expect(centers.length).toBeGreaterThan(1);
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
  psql(`UPDATE workspaces SET integration_alerts = NULL WHERE slug = 'southbeam'`);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("a tap opens the help on a title and keeps it on the screen", async ({ page }) => {
    await page.goto("/automation/reply-times");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "How reply times work" }).tap();
    const box = (await page.getByRole("tooltip").boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  });
});

test.describe("the order of the rules", () => {
  const names = ["Bugs", "Ideas", "Questions"];
  test.beforeEach(() => {
    psql(`DELETE FROM routing_rules WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = 'southbeam')`);
    ["bug", "idea", "question"].forEach((type, i) =>
      psql(`INSERT INTO routing_rules (workspace_id, name, position, match, outcome) SELECT id, '${type}', ${i}, '{"types":["${type}"]}', 'person' FROM workspaces WHERE slug = 'southbeam'`));
  });
  test.afterAll(() => { psql(`DELETE FROM routing_rules WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = 'southbeam')`); });

  const list = (page: Page) => page.locator("[data-lane=rules] [data-card]").getByRole("link");
  const grip = (page: Page, name: string) => page.getByRole("button", { name: `Move: ${name}`, exact: true });
  async function saved(page: Page, order: string[]) {
    await expect(page.getByText("Order saved")).toBeVisible();
    await expect(list(page)).toHaveText(order);
    await page.reload();
    await expect(list(page)).toHaveText(order);
  }

  test("a rule is dragged to a new place, and a click still opens it", async ({ page }) => {
    await page.goto("/automation");
    await page.waitForLoadState("networkidle");
    await expect(list(page)).toHaveText(names);
    const from = (await grip(page, "Questions").boundingBox())!;
    const to = (await grip(page, "Bugs").boundingBox())!;
    await page.mouse.move(from.x + 10, from.y + 10);
    await page.mouse.down();
    await page.mouse.move(from.x + 10, from.y - 20, { steps: 4 });
    await page.mouse.move(to.x + 10, to.y, { steps: 8 });
    await expect(page.locator("[data-slot]")).toBeVisible();
    await page.mouse.up();
    await saved(page, ["Questions", "Bugs", "Ideas"]);
    await list(page).first().click();
    await expect(page).toHaveURL(/\/automation\/rules\//);
  });

  test("the keyboard moves a rule, and Escape puts it back", async ({ page }) => {
    await page.goto("/automation");
    await page.waitForLoadState("networkidle");
    await grip(page, "Bugs").focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowDown");
    await expect(list(page)).toHaveText(["Ideas", "Bugs", "Questions"]);
    await page.keyboard.press("Escape");
    await expect(list(page)).toHaveText(names);
    await expect(grip(page, "Bugs")).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Space");
    await saved(page, ["Ideas", "Questions", "Bugs"]);
  });

  test.describe("by touch", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    test("the grip drags at once", async ({ page }) => {
      await page.goto("/automation");
      await page.waitForLoadState("networkidle");
      const from = (await grip(page, "Bugs").boundingBox())!;
      const to = (await grip(page, "Questions").boundingBox())!;
      const cdp = await page.context().newCDPSession(page);
      const x = from.x + from.width / 2, y0 = from.y + from.height / 2, y1 = to.y + to.height;
      const send = (type: "touchStart" | "touchMove" | "touchEnd", y?: number) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints: y === undefined ? [] : [{ x, y }] });
      await send("touchStart", y0);
      for (let i = 1; i <= 12; i++) await send("touchMove", y0 + ((y1 - y0) * i) / 12);
      await expect(page.locator("[data-slot]")).toBeVisible();
      await send("touchEnd");
      await saved(page, ["Ideas", "Questions", "Bugs"]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    });
  });
});
