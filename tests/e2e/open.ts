import { expect, type Page } from "@playwright/test";

/**
 * Every journey starts from a fresh seed blueprint, so a test never inherits
 * another test's saved revision. `new-seed` creates a new blueprint; the app
 * opens the most recent one.
 */
export async function openSeed(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  const previous = (await page.locator("#branch-select").count())
    ? await page.locator("#branch-select").inputValue()
    : null;
  if (await page.locator("#start-seed").count()) {
    await page.locator("#start-seed").click();
  } else {
    await page.locator("#new-seed").click();
  }
  if (previous) {
    await expect
      .poll(() => page.locator("#branch-select").inputValue().catch(() => previous))
      .not.toBe(previous);
  }
  await expect(page.locator("#feasible-units")).toHaveText("6 served");
  await expect(page.locator("#save-state")).toHaveText("Saved");
}

/** The accounting packet: four cases, reviewer minutes, no selling price. */
export async function openAccounting(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  const previous = (await page.locator("#branch-select").count())
    ? await page.locator("#branch-select").inputValue()
    : null;
  if (await page.locator("#start-accounting").count()) {
    await page.locator("#start-accounting").click();
  } else {
    await page.locator("#new-seed-kind").selectOption("accounting");
    await page.locator("#new-seed").click();
  }
  if (previous) {
    await expect
      .poll(() => page.locator("#branch-select").inputValue().catch(() => previous))
      .not.toBe(previous);
  }
  await expect(page.locator("#feasible-units")).toHaveText("4 served");
  await expect(page.locator("#contribution")).toHaveText("unknown");
  await expect(page.locator("#save-state")).toHaveText("Saved");
}
