import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * R2-2 / D-43: a trial's preregistration is corrected by appending a dated,
 * reasoned amendment. The panel and the return visit read the value in force; the
 * declared value stays on the record. Without a reason the control stays disabled.
 *
 * Written, not yet run (the gate owns the API port while it is running).
 */
test("an amendment is appended with its reason and every screen reads the value in force", async ({
  page,
}) => {
  await openSeed(page);
  await page.locator("#open-trials").click();
  await expect(page.locator("#trial-panel")).toBeVisible();
  await page.locator("#trial-basis").selectOption("operator_replay");
  await page.locator("#trial-owner").fill("Shop owner");
  await page.locator("#trial-question").fill("Does cheaper stock keep the two-day promise?");
  await page.locator("#trial-eligible").fill("Standard-stock orders in one week");
  await page.locator("#trial-prediction").fill("Contribution rises; the promise does not change.");
  await page.locator("#trial-rival").fill("The cheaper stock arrives late.");
  await page.locator("#trial-measures").fill("weekly_contribution");
  await page.locator("#trial-stop").fill("Any late delivery on the tested cohort");
  await page.locator("#trial-review").fill("2026-12-20");
  await page.locator("#declare-trial").click();

  const trial = page.locator("#trial-list li[data-trial]").first();
  const id = await trial.getAttribute("data-trial");
  await expect(page.locator(`#trial-amendments-${id}`)).toHaveCount(0);

  await page.locator(`#trial-amend-form-${id} summary`).click();
  await page.locator(`#trial-amend-field-${id}`).selectOption("next_review");
  await page.locator(`#trial-amend-value-${id}`).fill("2027-01-15");
  // A value without a reason cannot be sent.
  await expect(page.locator(`#trial-amend-${id}`)).toBeDisabled();
  await page.locator(`#trial-amend-reason-${id}`).fill("Holiday closure");
  await page.locator(`#trial-amend-by-${id}`).fill("Operations lead");
  await expect(page.locator(`#trial-amend-${id}`)).toBeEnabled();
  await page.locator(`#trial-amend-${id}`).click();

  const history = page.locator(`#trial-amendments-${id}`);
  await expect(history).toBeVisible();
  await expect(history).toHaveAttribute("data-amended", "next_review");
  await expect(history).toContainText("Next review: 2026-12-20 → 2027-01-15 by Operations lead");
  await expect(history).toContainText("reason: Holiday closure");

  // It is the database, not the drawer: the amendment survives a reload, and the
  // return visit reads the date in force, not the declared one.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-trials").click();
  await expect(page.locator(`#trial-amendments-${id}`)).toContainText("2027-01-15");
  await page.getByRole("button", { name: "Close" }).click();
  await page.locator("#open-return").click();
  await expect(page.locator(`#return-visit-${id}`)).toContainText("next review 2027-01-15");
  await expect(page.locator(`#return-visit-${id}`)).not.toContainText("next review 2026-12-20");
});
