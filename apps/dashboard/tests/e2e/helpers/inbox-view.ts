import type { Page } from "@playwright/test";

// The inbox's loop-turn views (Your turn, Waiting, Closed, Mine, All) live in
// one dropdown. Its button is named "Inbox view: <label>".
export const viewButton = (page: Page) => page.getByRole("button", { name: /^Inbox view/ });

/** Opens the view dropdown and picks the view whose label starts with `name`. */
export async function pickView(page: Page, name: string): Promise<void> {
  await viewButton(page).click();
  await page.getByRole("listbox", { name: "Inbox view" }).getByRole("option", { name: new RegExp(`^${name}`) }).click();
}

/** Each view's count, read from the dropdown's options (the menu closes again). */
export async function viewCounts(page: Page): Promise<Record<string, number>> {
  await viewButton(page).click();
  const labels = await page.getByRole("listbox", { name: "Inbox view" }).getByRole("option").allInnerTexts();
  await page.keyboard.press("Escape");
  const out: Record<string, number> = {};
  for (const l of labels) {
    const m = l.match(/^(.*?) · (\d+)/);
    if (m) out[m[1]!.trim()] = parseInt(m[2]!, 10);
  }
  return out;
}
