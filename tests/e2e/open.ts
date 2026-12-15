import { visitProof } from "./proof";
import { expect, type Page } from "@playwright/test";

/**
 * Every journey starts from a fresh seed blueprint, so a test never inherits
 * another test's saved revision. `new-seed` creates a new blueprint; the app
 * opens the most recent one.
 */
export async function openSeed(page: Page): Promise<void> {
  await visitProof(page);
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
  await visitProof(page);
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

/**
 * Prepare the printable artifact the way the product does (M1.4): one
 * permission check, then print. Headless Chromium shows no dialog, so
 * window.print is replaced with a counter; the prepared sheet is what the test
 * then reads under print media. The workspace itself never prints.
 */
export async function preparePrint(
  page: Page,
  options: { kind?: "interview" | "pilot" | "product" | "disposition" } = {},
): Promise<void> {
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => {
    const state = window as unknown as { __printed?: number };
    state.__printed = 0;
    window.print = () => {
      state.__printed = (state.__printed ?? 0) + 1;
    };
  });
  const drawerOpen = await page
    .locator("#export-panel")
    .isVisible()
    .catch(() => false);
  if (options.kind) {
    if (!drawerOpen) await page.locator("#open-export").click();
    const id =
      options.kind === "pilot"
        ? "#doc-pilot"
        : options.kind === "product"
          ? "#doc-product"
          : options.kind === "disposition"
            ? "#doc-disposition"
            : "#doc-interview";
    await page.locator(id).click();
    await page.locator("#print-document").click();
  } else {
    await page.locator("#print-card").click();
  }
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __printed?: number }).__printed ?? 0))
    .toBeGreaterThan(0);
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#print-sheet")).toBeVisible();
}