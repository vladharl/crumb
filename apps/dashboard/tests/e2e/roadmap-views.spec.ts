import { test, expect, type Page } from "@playwright/test";

const viewButton = (page: Page) => page.getByRole("button", { name: /^Roadmap view/ });

test("filter the roadmap, save it as a view, open it by its link, change it and delete it", async ({ page }) => {
  const name = `Planned work ${Date.now()}`;
  await page.goto("/initiatives");
  await expect(viewButton(page)).toBeVisible({ timeout: 10_000 });

  await page.getByRole("button", { name: /^Filter/ }).click();
  const filter = page.getByRole("dialog", { name: "Filter" });
  await filter.getByRole("button", { name: /^Stage/ }).click();
  await page.getByRole("menuitemcheckbox", { name: "Shipped" }).click();
  await page.keyboard.press("Escape");
  await filter.getByRole("button", { name: /^Condition/ }).click();
  await page.getByRole("option", { name: "is not" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Stage is not Shipped" })).toBeVisible();

  await page.getByRole("button", { name: "Save view" }).click();
  await page.getByRole("textbox", { name: "View name" }).fill(name);
  await page.getByRole("radio", { name: "Everyone" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(viewButton(page)).toHaveAccessibleName(`Roadmap view: ${name}`);
  await expect(page).toHaveURL(/\/initiatives\?view=[0-9a-f-]{36}$/);

  // The link opens the same view, saved.
  const link = page.url();
  await page.goto("/initiatives");
  await expect(viewButton(page)).toHaveAccessibleName("Roadmap view: All items");
  await page.goto(link);
  await expect(viewButton(page)).toHaveAccessibleName(`Roadmap view: ${name}`);
  await expect(page.getByRole("button", { name: "Stage is not Shipped" })).toBeVisible();

  // A change is saved into it, or undone.
  await page.getByRole("button", { name: "Display" }).click();
  await page.getByRole("button", { name: /^Show as/ }).click();
  await page.getByRole("option", { name: "List" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("table", { name: "Roadmap items" })).toBeVisible();
  await page.getByRole("button", { name: "Save view" }).click();
  await page.getByRole("button", { name: `Update ${name} for everyone` }).click();
  await expect(page).toHaveURL(link);
  await expect(page.getByRole("table", { name: "Roadmap items" })).toBeVisible();

  await page.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("button", { name: "Delete view" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete view" }).click();
  await expect(viewButton(page)).toHaveAccessibleName("Roadmap view: All items");
  await page.goto(link);
  await expect(page.getByText("This view was deleted or isn't shared with you.")).toBeVisible();
});
