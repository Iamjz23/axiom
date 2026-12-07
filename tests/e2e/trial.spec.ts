import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook section 8 and item 6: declare a trial against a frozen run before
 * looking at outcomes, then amend it with an observation and a verdict. The
 * prediction is frozen; "not yet observed" is a real state, not a zero.
 */
test("a trial is declared against a frozen run and amended with an observation", async ({ page }) => {
  await openSeed(page);
  // Freeze a comparison so the trial has an immutable input.
  await page.locator("#fork-name").fill("Cheaper materials");
  await page.locator("#fork-button").click();
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#field-unit-cents").fill("20");
  await page.waitForTimeout(700);
  await page.locator("#compare-button").click();
  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#decision-run")).toContainText("Frozen run");
  await page.getByRole("button", { name: "Close" }).click();

  await page.locator("#open-trials").click();
  await expect(page.locator("#trial-panel")).toBeVisible();
  await expect(page.locator("#trial-run option")).not.toHaveCount(1);
  const runValue = await page.locator("#trial-run option").nth(1).getAttribute("value");
  await page.locator("#trial-run").selectOption(runValue as string);
  await page.locator("#trial-basis").selectOption("operator_replay");
  await page.locator("#trial-owner").fill("Shop owner");
  await page.locator("#trial-question").fill("Does cheaper stock keep the two-day promise?");
  await page.locator("#trial-eligible").fill("Standard-stock orders in one week");
  await page.locator("#trial-excluded").fill("Rush orders already escalated");
  await page.locator("#trial-prediction").fill("Contribution rises; the promise does not change.");
  await page.locator("#trial-rival").fill("The cheaper stock arrives late and the promise slips.");
  await page.locator("#trial-measures").fill("weekly_contribution\npromise_days");
  await page.locator("#trial-stop").fill("Any late delivery on the tested cohort");
  await page.locator("#trial-review").fill("2026-12-20");
  await page.locator("#declare-trial").click();

  const trial = page.locator("#trial-list li[data-trial]").first();
  await expect(trial).toHaveAttribute("data-verdict", "pending");
  await expect(trial).toContainText("Prediction (frozen): Contribution rises");
  await expect(trial).toContainText("Observed: not yet observed");

  const id = await trial.getAttribute("data-trial");
  await page.locator(`#trial-observation-${id}`).fill("6 orders: 5 on time, 1 reworked, contribution +CAD 12.");
  await page.locator(`#trial-revise-${id}`).click();
  await expect(trial).toHaveAttribute("data-verdict", "revise");
  await expect(page.locator(`#trial-observed-${id}`)).toContainText("6 orders: 5 on time");

  // The declaration survives a reload, and the prediction still reads as frozen.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-trials").click();
  const reloaded = page.locator("#trial-list li[data-trial]").first();
  await expect(reloaded).toHaveAttribute("data-verdict", "revise");
  await expect(reloaded).toContainText("Prediction (frozen): Contribution rises");
  await expect(reloaded).toContainText("6 orders: 5 on time");
});
