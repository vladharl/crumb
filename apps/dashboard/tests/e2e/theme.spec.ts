import { test, expect, type Page } from "@playwright/test";

// The app is light until someone picks otherwise, even on a dark device.
// "Match device" is a saved choice of its own, so it survives a reload.

test.use({ colorScheme: "dark" });

const mode = (page: Page) => page.locator("html").getAttribute("data-theme");

async function pick(page: Page, label: string) {
  await page.getByRole("button", { name: "Account menu" }).filter({ visible: true }).click();
  await page.getByRole("button", { name: /^Theme:/ }).click();
  await page.getByRole("option", { name: label }).click();
}

test("light by default on a dark device; each pick is kept", async ({ page }) => {
  await page.goto("/home");
  expect(await mode(page)).toBe("light");
  await page.getByRole("button", { name: "Account menu" }).filter({ visible: true }).click();
  await expect(page.getByRole("button", { name: "Theme: Light" })).toBeVisible();
  await page.keyboard.press("Escape");

  await pick(page, "Dark");
  await expect.poll(() => mode(page)).toBe("dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.reload();
  expect(await mode(page)).toBe("dark");

  await pick(page, "Match device");
  await expect.poll(() => mode(page)).toBe("light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => mode(page)).toBe("dark");
  await page.reload();
  expect(await mode(page)).toBe("dark");
  await page.getByRole("button", { name: "Account menu" }).filter({ visible: true }).click();
  await expect(page.getByRole("button", { name: "Theme: Match device" })).toBeVisible();
});

// The sidebar clips what leaves it, so the open menu must stay inside.
for (const side of ["full", "mini"]) {
  test(`the Theme menu shows whole in the ${side} sidebar`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: "crumb_side", value: side, url: baseURL! }]);
    await page.goto("/home");
    await page.getByRole("button", { name: "Account menu" }).filter({ visible: true }).click();
    await page.getByRole("button", { name: /^Theme:/ }).click();
    await page.waitForTimeout(400); // the menu's open animation
    for (const label of ["Light", "Dark", "Match device"]) {
      const whole = await page.getByRole("option", { name: label }).evaluate(el => {
        const r = el.getBoundingClientRect(), y = r.top + r.height / 2;
        return [r.left + 4, r.right - 4].every(x => el.contains(document.elementFromPoint(x, y)));
      });
      expect(whole, label).toBe(true);
    }
  });
}
