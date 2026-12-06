import { expect, type Page } from "@playwright/test";

/**
 * Every journey starts from a fresh seed blueprint, so a test never inherits
 * another test's saved revision. `new-seed` creates a new blueprint; the app
 * opens the most recent one.
 */
export async function openSeed(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (await page.locator("#start-seed").count()) {
    await page.locator("#start-seed").click();
  } else {
    await page.locator("#new-seed").click();
  }
  await expect(page.locator("#feasible-units")).toHaveText("6 served");
  await expect(page.locator("#save-state")).toHaveText("Saved");
}
