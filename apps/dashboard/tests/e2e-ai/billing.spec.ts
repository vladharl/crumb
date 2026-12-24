import { test, expect, type Locator, type Page } from "@playwright/test";
import { psql } from "../e2e/helpers/mint";

// Billing for a Free Cloud workspace. The plan picker keeps the visitor's pick
// from the URL (signup, or a canceled Checkout) and shows the list prices when
// Stripe isn't configured, as here (lib/stripe.ts LIST_PRICES); the return from
// Checkout says what happened and waits for the webhook; and the paid features
// show locked, with the way to upgrade, instead of vanishing. Setup puts
// southbeam on an active Growth plan: each test makes it Free (plan_id free and
// no subscription, which is what a Free workspace is) and the end restores it.

const WS = "slug = 'southbeam'";
let saved: [plan: string, status: string];

test.beforeAll(() => {
  saved = psql(`SELECT plan_id, coalesce(subscription_status, '') FROM workspaces WHERE ${WS}`).split("|") as [string, string];
});
test.beforeEach(() => psql(`UPDATE workspaces SET plan_id = 'free', subscription_status = NULL WHERE ${WS}`));
test.afterAll(() => {
  const [plan, status] = saved;
  psql(`UPDATE workspaces SET plan_id = '${plan}', subscription_status = ${status ? `'${status}'` : "NULL"} WHERE ${WS}`);
});

const planCard = (page: Page, name: "Team" | "Growth") =>
  page.locator(".card.col", { has: page.locator(".serif.text-md", { hasText: new RegExp(`^${name}$`) }) });
const picked = (card: Locator) => card.evaluate((el) => (el as HTMLElement).style.borderColor === "var(--accent)");
// The interval is a dropdown; its button is named "Billing interval: <picked>".
const intervalMenu = (page: Page) => page.getByRole("button", { name: /^Billing interval/ });
const expectInterval = (page: Page, label: "Monthly" | "Annual") =>
  expect(intervalMenu(page)).toHaveAccessibleName(`Billing interval: ${label}`);

test("a plan link preselects its plan and interval, at the list prices", async ({ page }) => {
  await page.goto("/settings/billing?plan=team&interval=month");
  // Stripe isn't configured here: members read it in plain words (the env
  // var detail goes to the server log).
  await expect(page.getByText("Billing isn't available right now.")).toBeVisible();

  const team = planCard(page, "Team");
  const growth = planCard(page, "Growth");
  await expectInterval(page, "Monthly");
  expect(await picked(team)).toBe(true);
  expect(await picked(growth)).toBe(false);

  // $36 and $124 a month; $29 and $99 a month billed annually.
  await expect(team).toContainText("$36/mo");
  await expect(team).toContainText("Billed monthly.");
  await expect(growth).toContainText("$124/mo");
  await expect(page.getByText("Save 19% with annual billing")).toBeVisible();

  await intervalMenu(page).click();
  await page.getByRole("option", { name: "Annual" }).click();
  await expect(team).toContainText("$29/mo");
  await expect(team).toContainText("Billed $348 a year, saving $84.");
  await expect(growth).toContainText("$99/mo");
  await expect(growth).toContainText("Billed $1,188 a year, saving $300.");
});

test("a canceled Checkout says so and keeps the pick", async ({ page }) => {
  // The cancel_url createCheckoutSession hands Stripe.
  await page.goto("/settings/billing?stripe=cancel&plan=growth&interval=year");
  await expect(page.getByRole("status")).toHaveText("Checkout canceled. You weren't charged.");
  await expectInterval(page, "Annual");
  expect(await picked(planCard(page, "Growth"))).toBe(true);
  expect(await picked(planCard(page, "Team"))).toBe(false);
});

test("back from a paid Checkout, it says the plan is activating and polls until the webhook lands", async ({ page }) => {
  // router.refresh() refetches this page's server components (an RSC request).
  let refreshes = 0;
  page.on("request", (req) => {
    const h = req.headers();
    if (new URL(req.url()).pathname === "/settings/billing" && h["rsc"] === "1" && !h["next-router-prefetch"]) refreshes++;
  });

  await page.goto("/settings/billing?stripe=success");
  await expect(page.getByRole("status")).toHaveText("Payment received. Activating your plan…");
  // No picker while it waits, so a slow activation can't invite a second payment.
  await expect(intervalMenu(page)).toHaveCount(0);
  await expect.poll(() => refreshes, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);

  // What the Stripe webhook writes; the next poll picks it up.
  psql(`UPDATE workspaces SET plan_id = 'team', subscription_status = 'active' WHERE ${WS}`);
  await expect(page.getByRole("status")).toHaveText(
    "Payment received. You're on the Team plan now. Thanks for upgrading.",
    { timeout: 10_000 },
  );
});

test("on Free, AI is on with its own allowance, and the plans above it show what they add", async ({ page }) => {
  psql(`DELETE FROM usage_counters WHERE metric LIKE '%ai' AND workspace_id IN (SELECT id FROM workspaces WHERE ${WS})`);
  psql(`INSERT INTO usage_counters (workspace_id, metric, period, count) SELECT id, 'ai', to_char(now() at time zone 'UTC', 'YYYY-MM'), 50 FROM workspaces WHERE ${WS}`);
  try {
    await page.goto("/settings/billing");
    const main = page.getByRole("main");
    await expect(main.getByText("50 / 50")).toBeVisible();
    await expect(main.getByText("50 actions a month")).toBeVisible();
    // Nothing the plan doesn't have, so there is nothing to break down.
    await expect(main.getByRole("list", { name: "AI actions by kind" })).toHaveCount(0);
    await expect(planCard(page, "Team")).toContainText("Fix with AI: code fixes your team starts");
    await expect(planCard(page, "Team")).not.toContainText("Auto-fix");
    await expect(planCard(page, "Growth")).toContainText("Auto-fix: code fixes your rules start");

    // Used up: Ask says so, with the way to a bigger allowance.
    await page.goto("/ask");
    await expect(page.getByRole("link", { name: "See plans" })).toHaveAttribute("href", "/settings/billing");
  } finally {
    psql(`DELETE FROM usage_counters WHERE metric = 'ai' AND workspace_id IN (SELECT id FROM workspaces WHERE ${WS})`);
  }
});

test("integrations shows the admin a neutral upgrade notice with See plans", async ({ page }) => {
  await page.goto("/settings/integrations");
  const notice = page.getByRole("note").filter({
    hasText: "The Team plan adds one-click Linear, Jira and GitHub, plus CRM sync and feedback connectors.",
  });
  await expect(notice.getByRole("link", { name: "See plans" })).toHaveAttribute("href", "/settings/billing?plan=team");
  // Neutral: the card surface, not the success or error banner.
  expect(await notice.evaluate((el) => (el as HTMLElement).style.background)).toBe("var(--surface)");
  // Session replay, under Connections, names the plan that has it.
  await page.goto("/settings/integrations#session-record");
  await expect(
    page.getByRole("note").filter({ hasText: "The Growth plan adds session replay." }).getByRole("link", { name: "See plans" }),
  ).toHaveAttribute("href", "/settings/billing?plan=growth");
});

test("a Team subscriber's notice says Change plan, and billing offers Growth above it", async ({ page }) => {
  psql(`UPDATE workspaces SET plan_id = 'team', subscription_status = 'active' WHERE ${WS}`);
  await page.goto("/settings/integrations#session-record");
  await page.getByRole("note").filter({ hasText: "The Growth plan adds session replay." })
    .getByRole("link", { name: "Change plan" }).click();

  await expect(page).toHaveURL(/\/settings\/billing\?plan=growth$/);
  // Only the plan above Team, preselected. Support makes the change.
  await expect(planCard(page, "Growth")).toBeVisible();
  await expect(planCard(page, "Team")).toHaveCount(0);
  expect(await picked(planCard(page, "Growth"))).toBe(true);
  await expect(planCard(page, "Growth").getByRole("button", { name: "Contact support to upgrade" })).toBeVisible();
});

test("an Enterprise workspace with unlimited usage reads as that, with no subscription to manage", async ({ page }) => {
  psql(`UPDATE workspaces SET plan_id = 'growth', subscription_status = 'active', enterprise = true, unlimited_usage = true WHERE ${WS}`);
  psql(`DELETE FROM usage_counters WHERE metric LIKE '%ai' AND workspace_id IN (SELECT id FROM workspaces WHERE ${WS})`);
  psql(`INSERT INTO usage_counters (workspace_id, metric, period, count) SELECT id, 'agent_ai', to_char(now() at time zone 'UTC', 'YYYY-MM'), 2 FROM workspaces WHERE ${WS} ON CONFLICT (workspace_id, metric, period) DO UPDATE SET count = 2`);
  try {
    await page.goto("/settings/billing");
    const main = page.getByRole("main");
    await expect(main.getByText("Enterprise", { exact: true })).toBeVisible();
    await expect(main.getByText("Growth", { exact: true })).toHaveCount(0);
    await expect(main.getByText("Single sign-on and SCIM")).toBeVisible();
    await expect(main.getByText("Health information protection")).toBeVisible();
    await expect(main.getByRole("list", { name: "AI actions by kind" }).getByRole("listitem")).toHaveText([
      "New requests, drafts and Ask0", "Chat assistant0", "Code fixes0", "Background reviewer2", "Connected sources0", "Topics and reviews0",
    ]);
    await expect(main.getByText("2 / Unlimited")).toBeVisible();
    await expect(main.getByText("10,000")).toHaveCount(0);
    await expect(main.getByRole("button", { name: "Manage subscription" })).toHaveCount(0);
  } finally {
    psql(`UPDATE workspaces SET enterprise = false, unlimited_usage = false WHERE ${WS}`);
  }
});
