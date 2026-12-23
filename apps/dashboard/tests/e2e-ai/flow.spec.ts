import { execSync } from "node:child_process";
import { test, expect, type Page } from "@playwright/test";
import { submitWidgetItem } from "./helpers";
import { uniqueTag } from "../e2e/helpers/unique";

// One flow from a customer's report to where it goes (lib/flow): an admin
// writes the rules, the reports follow them, the request shows why, and a
// teammate can correct it. Auto-fix stays on "Watch only", so nothing is
// sent to GitHub.

const psql = (sql: string) => execSync(process.env.DATABASE_URL
  ? `psql "${process.env.DATABASE_URL}" -tA -c "${sql}"`
  : `docker exec -i crumb-postgres psql -tA -U crumb -d crumb -c "${sql}"`, { encoding: "utf8" }).trim();
const clean = () => psql("DELETE FROM routing_rules WHERE workspace_id=(SELECT id FROM workspaces WHERE slug='southbeam')");

test.beforeAll(() => {
  clean();
  psql("UPDATE workspaces SET github_app_install_id='1', github_default_repo='acme/app', fix='{}' WHERE slug='southbeam'");
});
test.afterAll(() => {
  clean();
  psql("UPDATE workspaces SET github_app_install_id=NULL, github_default_repo=NULL, fix='{}' WHERE slug='southbeam'");
});

// A dropdown's name is its label and what it shows ("Goes to: Product").
const drop = (page: Page, label: string) => page.getByRole("button", { name: new RegExp(`^${label}(:|$)`) }).first();
async function pick(page: Page, label: string, option: string) {
  await drop(page, label).click();
  await page.getByRole("option", { name: option, exact: true }).or(page.getByRole("menuitemcheckbox", { name: option, exact: true })).first().click();
}

async function addRule(page: Page, name: string, type: string, lane: string) {
  await page.goto("/automation");
  await page.getByRole("link", { name: "Add rule" }).click();
  await pick(page, "Type", type);
  await page.keyboard.press("Escape");
  await pick(page, "Then", lane);
  await page.getByLabel("and call this rule").fill(name);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/automation$/);
  await expect(page.getByRole("link", { name: `${type}s`, exact: true })).toBeVisible();
}

test("rules send reports to a fix, to product or to a person, and say why", async ({ page, request }) => {
  test.setTimeout(60_000);
  const tag = uniqueTag();
  const from = { email: `cara+${tag}@acme.co`, accountName: "Acme Co", name: "Cara" };

  await addRule(page, "Small bugs", "Bug", "let Crumb write a fix");
  await addRule(page, "Ideas", "Idea", "mark it for product");
  await page.goto("/automation/auto-fix");
  await pick(page, "Auto-fix", "Watch only");
  await expect(page.locator("#auto-fix").getByText("Watch only").first()).toBeVisible();
  await expect(drop(page, "Most changed lines")).toBeVisible();

  const bug = await submitWidgetItem(request, { ...from, type: "bug", title: `Export button does nothing ${tag}`, body: "I click Export on the payroll page and no file arrives." });
  const idea = await submitWidgetItem(request, { ...from, type: "idea", title: `Dark theme ${tag}`, body: "A dark theme would help our night shift." });
  const secret = await submitWidgetItem(request, { ...from, type: "bug", title: `Wrong list ${tag}`, body: "The invoices page shows another customer's invoices to me." });

  const lane = (id: string) => psql(`SELECT lane FROM items WHERE short_id='${id}' AND workspace_id=(SELECT id FROM workspaces WHERE slug='southbeam')`);
  await expect.poll(() => [bug, idea, secret].map(lane), { timeout: 30_000 }).toEqual(["person", "product", "person"]);

  const card = page.locator(".card").filter({ hasText: "Goes to" }).filter({ hasText: "Rule" });
  await page.goto(`/thread/${bug}`);
  // Stays open on the next requests.
  await page.getByRole("button", { name: "All details" }).click();
  await expect(card).toContainText("Small bugs");
  await expect(card).toContainText(/would have been fixed/i);
  await page.goto(`/thread/${secret}`);
  await expect(card).toContainText("Small bugs");
  await expect(card).toContainText("A person should see this topic first");

  // A teammate corrects one, and it stays on record.
  await page.goto(`/thread/${idea}`);
  await expect(card).toContainText("Ideas");
  await pick(page, "Goes to", "A person");
  await expect(card).toContainText(/from product/);
  await expect.poll(() => lane(idea)).toBe("person");

  await page.goto("/automation");
  await page.getByRole("button", { name: "Try on past requests" }).click();
  await expect(page.getByText(`Dark theme ${tag}`)).toBeVisible();
  await page.goto("/automation/log");
  await expect(page.getByText(new RegExp(`to product: Dark theme ${tag}`))).toBeVisible();
  await page.goto("/automation/auto-fix");
  await expect(page.locator("#auto-fix")).toContainText("never moved by a teammate");
});

test("a request's customer sees none of it", async ({ request }) => {
  const tag = uniqueTag();
  const { mintWidgetJwt } = await import("./helpers");
  const who = { email: `kit+${tag}@acme.co`, accountName: "Acme Co", name: "Kit" };
  const id = await submitWidgetItem(request, { ...who, type: "bug", title: `Totals are off ${tag}`, body: "The total row leaves out the last line of the table." });
  const res = await request.get(`/api/v1/items/${id}`, { headers: { authorization: `Bearer ${mintWidgetJwt(who)}` } });
  const text = await res.text();
  expect(res.ok()).toBe(true);
  expect(text).not.toMatch(/"lane"|"decision"|"rule/);
  expect((JSON.parse(text) as { item: { fix_step?: string | null } }).item.fix_step ?? null).toBeNull();
});
