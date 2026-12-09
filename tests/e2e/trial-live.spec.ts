import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook M6.1: a live trial freezes the compared run, the threshold, the
 * baseline and comparison method, the schedule, the data custodian, the review
 * date and the shifted-burden measurement before it starts. A rehearsal may
 * leave them open.
 */
test("a live trial cannot start without its preregistration", async ({ page }) => {
  await openSeed(page);
  await page.locator("#fork-name").fill("Live trial");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(async () => {
    await page.locator('.react-flow__node[data-id="print"]').click();
    await expect(page.locator("#field-unit-cents")).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 20000 });
  await page.locator("#field-unit-cents").fill("20");
  await page.waitForTimeout(700);
  await page.locator("#compare-button").click();
  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#decision-run")).toContainText("Frozen run");
  await page.getByRole("button", { name: "Close" }).click();

  await page.locator("#open-trials").click();
  await page.locator("#trial-run").selectOption({ index: 1 });
  await page.locator("#trial-basis").selectOption("live_trial");
  await page.locator("#trial-owner").fill("Shop owner");
  await page.locator("#trial-question").fill("Does prefilled evidence release more orders?");
  await page.locator("#trial-eligible").fill("Standard-stock orders in one week");
  await page.locator("#trial-excluded").fill("Rush orders");
  await page.locator("#trial-prediction").fill("More releases at the same promise.");
  await page.locator("#trial-rival").fill("The clerk's extra check cancels the gain.");
  await page.locator("#trial-measures").fill("released_per_week\nclerk_minutes");
  await page.locator("#trial-stop").fill("Any late delivery");
  await page.locator("#trial-review").fill("2026-12-22");

  // The preregistration is missing: the gap names it and the button stays shut.
  await expect(page.locator("#trial-controls-gap")).toContainText("threshold");
  await expect(page.locator("#declare-trial")).toBeDisabled();

  await page.locator("#trial-threshold").fill("at least 12 of 20 released");
  await page.locator("#trial-baseline").fill("the frozen run at 15 released");
  await page.locator("#trial-method").fill("released per reviewer minute, same cohort");
  await page.locator("#trial-schedule").fill("two weeks, same arrival pattern");
  await page.locator("#trial-custodian").fill("Shop systems owner");
  await page.locator("#trial-shifted").fill("clerk minutes checking prefilled evidence");
  await page.locator("#trial-approver").fill("Shop owner");
  await page.locator("#trial-stopper").fill("Operations lead");
  await page.locator("#trial-period").fill("two weeks from 2026-12-08");
  await page.locator("#trial-exception").fill("Escalate a missing receipt the same day.");
  await page.locator("#trial-rollback").fill("Restore the previous release rule.");

  await expect(page.locator("#declare-trial")).toBeEnabled();
  await page.locator("#declare-trial").click();
  const trial = page.locator("#trial-list li[data-trial]").first();
  await expect(trial).toContainText("Prediction (frozen): More releases");
  const id = await trial.getAttribute("data-trial");
  await expect(page.locator(`#trial-prereg-${id}`)).toContainText("threshold at least 12 of 20");
  await expect(page.locator(`#trial-prereg-${id}`)).toContainText("shifted burden clerk minutes");
});
