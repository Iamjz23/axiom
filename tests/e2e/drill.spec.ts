import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * T09: two distinct unaided 2/2 attempts across both phases earn mastery; a
 * repeat, a hint, or a changed capacity does not.
 */
test("mechanism and transfer must both be passed unaided", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-drill").click();
  await expect(page.locator("#drill-panel")).toBeVisible();
  await expect(page.locator("#drill-question")).toContainText("100 available minutes");
  await page.locator("#drill-suggest").click();
  await expect(page.locator("#drill-lead-in")).toContainText("buyer asks");
  await expect(page.locator("#drill-panel")).toContainText("fixture");

  await page.locator("#drill-units").fill("8");
  await page.locator("#drill-resource").selectOption("operator");
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toHaveText("2 / 2");
  await expect(page.locator("#drill-mastery")).toContainText("transfer still open");

  // Repeating the same seen mechanism item is still only one variant.
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-mastery")).toContainText("transfer still open");
  await expect(page.locator("#drill-mastery")).not.toContainText("Mastered");

  await page.locator("#drill-phase-transfer").click();
  await expect(page.locator("#drill-question")).toContainText("220 available minutes");
  await page.locator("#drill-units").fill("18");
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toHaveText("2 / 2");
  await expect(page.locator("#drill-mastery")).toContainText("Mastered");
  await page.getByRole("button", { name: "Close" }).click();

  // A changed capacity starts a new fingerprint: mastery reopens.
  await page.getByRole("article", { name: /Constraint: Operator time/ }).click();
  await page.locator("#field-available-minutes").fill("90");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator("#open-drill").click();
  await expect(page.locator("#drill-mastery")).toContainText("no unaided 2/2");
  await expect(page.locator("#drill-mastery")).not.toContainText("Mastered");
});
