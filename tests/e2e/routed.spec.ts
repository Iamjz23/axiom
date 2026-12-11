import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook M3.4: the board with a split shows the routed result — released,
 * held, the binding pool and the mix — and keeps it through a save and reload.
 */
test("a split renders its routed result and survives a reload", async ({ page }) => {
  await openSeed(page);
  // D-06: the baseline stays schema 1; the split is saved on a fork.
  await page.locator("#fork-name").fill("Routed trial");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#add-decision").click();

  await expect(page.locator("#feasible-units")).toHaveText("6 released");
  await expect(page.locator("#requested-state")).toHaveText("Fits");
  await expect(page.locator("#result-note")).toContainText("released");
  await expect(page.locator("#bottleneck")).toContainText("Binding:");

  // Change the mix on the split itself.
  await page.locator("#field-split-standard").fill("4");
  await page.locator("#field-split-standard").press("Enter");
  await page.locator("#field-split-exception").fill("2");
  await page.locator("#field-split-exception").press("Enter");
  await expect(page.locator("#requested-load")).toContainText("4 standard + 2 exception");
  await expect(page.locator("#decision-driver")).toContainText("4 standard + 2 exception");
  // The old route and the routed week are shown at the same scale, with a
  // focusable change list drawn from the same result.
  await expect(page.locator("#comparison-old")).toContainText("Old route:");
  await expect(page.locator("#comparison-new")).toContainText("Routed:");
  await expect(page.locator("#comparison-reversal")).not.toBeEmpty();
  const changes = page.locator("#change-list button");
  await expect(changes.first()).toBeVisible();
  await changes.first().click();
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.id ?? ""))
    .toMatch(/^map-(old|new)-/);
  await expect(page.locator("#save-state")).toHaveText("Saved");

  // The memo states the same result: released/held/deferred, not a serial count.
  await page.locator("#open-export").click();
  const preview = page.locator("#export-preview");
  await expect(preview).toContainText("released");
  await expect(preview).toContainText("standard + 2 exception");
  await page.keyboard.press("Escape");

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#requested-load")).toContainText("4 standard + 2 exception");
  await expect(page.locator("#feasible-units")).toHaveText(/\d+ released/);
});
