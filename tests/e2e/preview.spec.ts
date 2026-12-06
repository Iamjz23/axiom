import { expect, test } from "@playwright/test";
import { openAccounting } from "./open";

/**
 * T14/T15: a preview names its origin, accepts only through a child branch,
 * and the older revision cannot be applied silently.
 */
test("a Deconstruct preview becomes a child, then Challenge and Re-Wire stay bounded", async ({ page }) => {
  await openAccounting(page);
  await page.locator("#open-ai").click();
  await expect(page.locator("#action-panel")).toBeVisible();

  await page.locator("#run-deconstruct").click();
  await expect(page.locator("#action-origin")).toHaveText("fixture");
  await expect(page.locator("#deconstruct-steps")).toContainText("Reviewer sign-off");
  await page.locator("#accept-deconstruct").click();
  await expect(page.locator("#action-accepted")).toContainText("child branch");
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.locator("#action-challenge").click();
  await page.locator("#run-challenge").click();
  await expect(page.locator("#challenge-question")).toContainText("when did the final file");
  await page.locator("#accept-challenge").click();
  await expect(page.locator("#action-accepted")).toContainText("Question kept");

  await page.locator("#action-rewire").click();
  await page.locator("#run-rewire").click();
  await expect(page.locator("#rewire-preview")).toContainText("Reviewer check");
  await expect(page.locator("#rewire-preview")).toContainText("insert");
  await page.locator("#apply-rewire-action").click();
  await expect(page.locator("#action-accepted")).toContainText("child branch");
  await expect(page.locator("#branch-select option")).toHaveCount(3);
  await expect(page.locator("#save-state")).toHaveText("Saved");
});
