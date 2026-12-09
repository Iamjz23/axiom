import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook M6.2: a typed observation is recorded with a status, then an
 * independent reviewer appends a dated decision. The reviewer cannot be the
 * person who recorded the figure.
 */
test("a typed observation is reviewed independently and dated", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-trials").click();
  await page.locator("#trial-basis").selectOption("operator_replay");
  await page.locator("#trial-owner").fill("Shop owner");
  await page.locator("#trial-question").fill("Does prefilled evidence release more orders?");
  await page.locator("#trial-eligible").fill("Standard-stock orders in one week");
  await page.locator("#trial-prediction").fill("More releases at the same promise.");
  await page.locator("#trial-rival").fill("The clerk's extra check cancels the gain.");
  await page.locator("#trial-measures").fill("released_per_week");
  await page.locator("#trial-stop").fill("Any late delivery");
  await page.locator("#trial-review").fill("2026-12-22");
  await page.locator("#declare-trial").click();
  const trial = page.locator("#trial-list li[data-trial]").first();
  const id = await trial.getAttribute("data-trial");

  await page.locator("#trial-status-" + id).selectOption("failure");
  await page.locator("#trial-observation-" + id).fill("6 orders: 4 on time, 2 reworked.");
  await page.locator("#trial-revise-" + id).click();
  await expect(page.locator("#trial-history-" + id)).toContainText("failure");
  await expect(page.locator("#trial-history-" + id)).toContainText("4 on time");

  await page.locator("#trial-reviewer-" + id).fill("AP lead");
  await page.locator("#trial-verify-" + id).click();
  await expect(page.locator("#trial-history-" + id)).toContainText("reviewed by AP lead");
  await expect(page.locator('#trial-history-' + id + ' [data-status="verified"]')).toBeVisible();

  // The person who recorded the figure cannot verify it themselves.
  await page.locator("#trial-reviewer-" + id).fill("Shop owner");
  await page.locator("#trial-verify-" + id).click();
  await expect(page.locator("#trial-error")).toContainText("must not be the person");
});
