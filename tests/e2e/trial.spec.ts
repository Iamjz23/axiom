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
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  // Under load the board can re-render mid-click; select until the inspector
  // actually shows this card instead of waiting out a 45 s fill timeout.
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
  // Predicted versus observed, plus the dated amendment that replaced nothing.
  await expect(page.locator(`#trial-compare-${id}`)).toContainText("Predicted: Contribution rises");
  await expect(page.locator(`#trial-compare-${id}`)).toContainText("Verdict: revise");
  await expect(page.locator(`#trial-history-${id} li`)).toHaveCount(1);
  await expect(page.locator(`#trial-history-${id} li`).first()).toContainText("6 orders: 5 on time");

  // The declaration survives a reload, and the prediction still reads as frozen.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-trials").click();
  const reloaded = page.locator("#trial-list li[data-trial]").first();
  await expect(reloaded).toHaveAttribute("data-verdict", "revise");
  await expect(reloaded).toContainText("Prediction (frozen): Contribution rises");
  await expect(reloaded).toContainText("6 orders: 5 on time");
});
/**
 * Handbook section 3, "Return visit": the previous prediction, the actual
 * observation and whether the recommendation changed. The prediction is read
 * back as frozen; nothing rewrites it.
 */
test("the return visit compares the frozen prediction with the observation and the current answer", async ({
  page,
}) => {
  await openSeed(page);
  await page.locator("#fork-name").fill("Cheaper materials");
  await page.locator("#fork-button").click();
  // The fork swaps the canvas; select the card only once the child is current.
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator('.react-flow__node[data-id="print"]').click();
  await page.locator("#field-unit-cents").fill("20");
  await page.waitForTimeout(700);
  await page.locator("#compare-button").click();
  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#decision-run")).toContainText("Frozen run");
  await page.getByRole("button", { name: "Close" }).click();

  await page.locator("#open-trials").click();
  const runValue = await page.locator("#trial-run option").nth(1).getAttribute("value");
  await page.locator("#trial-run").selectOption(runValue as string);
  await page.locator("#trial-owner").fill("Shop owner");
  await page.locator("#trial-question").fill("Does cheaper stock keep the two-day promise?");
  await page.locator("#trial-eligible").fill("Standard-stock orders in one week");
  await page.locator("#trial-excluded").fill("Rush orders already escalated");
  await page.locator("#trial-prediction").fill("Contribution rises; the promise does not change.");
  await page.locator("#trial-rival").fill("The cheaper stock arrives late.");
  await page.locator("#trial-measures").fill("weekly_contribution");
  await page.locator("#trial-stop").fill("Any late delivery on the tested cohort");
  await page.locator("#trial-review").fill("2026-12-20");
  await page.locator("#declare-trial").click();
  const id = await page.locator("#trial-list li[data-trial]").first().getAttribute("data-trial");
  await page.locator(`#trial-observation-${id}`).fill("6 orders: 5 on time, contribution +CAD 12.");
  await page.locator(`#trial-revise-${id}`).click();
  await expect(page.locator(`#trial-list li[data-trial="${id}"]`)).toHaveAttribute(
    "data-verdict",
    "revise",
  );
  await page.getByRole("button", { name: "Close" }).click();

  await page.locator("#open-return").click();
  await expect(page.locator("#return-panel")).toBeVisible();
  await expect(page.locator("#return-question")).toContainText("What changed since your last test?");
  await expect(page.locator("#return-summary")).toContainText("1 test");
  const visit = page.locator(`#return-visit-${id}`);
  await expect(visit).toHaveAttribute("data-changed", "false");
  await expect(visit).toContainText("Prediction (frozen): Contribution rises");
  await expect(page.locator(`#return-observed-${id}`)).toContainText("6 orders: 5 on time");
  await expect(page.locator(`#return-frozen-${id}`)).toContainText("Recommendation then:");
  await expect(page.locator(`#return-current-${id}`)).toContainText("Recomputed now:");
  await expect(page.locator(`#return-change-${id}`)).toContainText("did not change");

  // It survives a reload: the record is the database, not the drawer.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-return").click();
  await expect(page.locator(`#return-visit-${id}`)).toContainText("Contribution rises");
});

/**
 * Handbook 8: "If the operator chooses a live trial, agree on who can approve it,
 * who can stop it, the period, exception handling, success measure and rollback."
 * A live trial with no stopper is not bounded, so the control is disabled and the
 * panel says which control is missing.
 */
test("a live trial cannot be declared without its controls", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-trials").click();
  await expect(page.locator("#trial-panel, .drawer").first()).toBeVisible();
  await page.locator("#trial-basis").selectOption("live_trial");
  // M6.1: the gap names the preregistration as well as the five controls.
  await expect(page.locator("#trial-controls-gap")).toContainText("threshold");
  await expect(page.locator("#trial-controls-gap")).toContainText("who can approve");

  await page.locator("#trial-owner").fill("AP lead");
  await page.locator("#trial-question").fill("Does earlier matching release more exceptions?");
  await page.locator("#trial-eligible").fill("Duplicate-flag exceptions before the cutoff");
  await page.locator("#trial-stop").fill("Any unapproved release");
  await page.locator("#trial-prediction").fill("Clerk minutes fall; reviewer minutes rise.");
  await page.locator("#trial-rival").fill("The supplier reply arrives after the cutoff.");
  await expect(page.locator("#declare-trial")).toBeDisabled();

  await page.locator("#trial-approver").fill("AP lead");
  await page.locator("#trial-stopper").fill("Finance controller");
  await page.locator("#trial-period").fill("two weeks");
  await page.locator("#trial-exception").fill("Escalate an unresolved match the same day.");
  await page.locator("#trial-rollback").fill("Restore the previous matching rule.");
  await page.locator("#trial-measures").fill("correctly released exceptions per week");
  // The five controls alone are no longer enough: the preregistration and the
  // frozen run are still missing, so the declaration stays shut and says why.
  await expect(page.locator("#trial-controls-gap")).toBeVisible();
  await expect(page.locator("#declare-trial")).toBeDisabled();
});
