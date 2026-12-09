import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook M3.3: one gesture adds a compatible split and completes both arms.
 * The graph saves as schema 2 and survives a reload. (The routed result strip is
 * M3.4; this journey proves the board and the save path.)
 */
test("a split is inserted with both arms and survives a reload", async ({ page }) => {
  await openSeed(page);
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#add-decision").click();
  await expect(page.getByRole("article", { name: /Split: Route by receipt match/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /Process: Standard path/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /Process: Exception path/ })).toBeVisible();
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.getByRole("article", { name: /Split: Route by receipt match/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /Process: Standard path/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /Process: Exception path/ })).toBeVisible();
});
