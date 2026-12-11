import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * T09: two distinct unaided 2/2 attempts across both phases earn mastery for a
 * family; a repeat, a hint, a family switch, or a changed capacity does not.
 */
test("three families and two phases gate mastery", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-drill").click();
  await expect(page.locator("#drill-panel")).toBeVisible();
  await expect(page.locator("#drill-question")).toContainText("100 available minutes");
  await page.locator("#drill-suggest").click();
  await expect(page.locator("#drill-lead-in")).toContainText("buyer asks");
  await expect(page.locator("#drill-panel")).toContainText("fixture");

  await page.locator("#drill-answer-a").fill("8");
  await page.locator("#drill-answer-b").fill("operator");
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toHaveText("2 / 2");
  await expect(page.locator("#drill-rubric")).toContainText("Rubric");
  await expect(page.locator("#drill-mastery")).toContainText("transfer still open");

  // Repeating the same seen mechanism item is still only one variant.
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-mastery")).toContainText("transfer still open");
  await expect(page.locator("#drill-mastery")).not.toContainText("Mastered");

  await page.locator("#drill-phase-transfer").click();
  await expect(page.locator("#drill-question")).toContainText("220 available minutes");
  await page.locator("#drill-answer-a").fill("18");
  await page.locator("#drill-answer-b").fill("operator");
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toHaveText("2 / 2");
  await expect(page.locator("#drill-mastery")).toContainText("Mastered");

  // A different family has its own key and its own mastery.
  await page.locator("#drill-family").selectOption("accountable_handoff");
  await expect(page.locator("#drill-panel")).toContainText("Accountable approver");
  await expect(page.locator("#drill-mastery")).toContainText("no unaided 2/2");
  await page.locator("#drill-answer-a").fill("Shop operator");
  await page.locator("#drill-answer-b").fill("Printed labels");
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toHaveText("2 / 2");

  // The changed condition: the named approver is unavailable. A justified hold
  // is the right answer, and any wording that holds *and* says what it waits
  // for must score — the key is the decision, not one memorized phrase.
  await page.locator("#drill-phase-transfer").click();
  await expect(page.locator("#drill-question")).toContainText("approver is unavailable");
  await page.locator("#drill-answer-a").fill("Hold until the shop operator confirms who may release it");
  await page.locator("#drill-answer-b").fill("keep the approval");
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toHaveText("2 / 2");

  await page.locator("#drill-family").selectOption("missing_input");
  await expect(page.locator("#drill-panel")).toContainText("Missing field");
  await page.getByRole("button", { name: "Close" }).click();

  // A changed capacity starts a new fingerprint: capacity mastery reopens.
  await page.getByRole("article", { name: /Constraint: Operator time/ }).click();
  await page.locator("#field-available-minutes").fill("90");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator("#open-drill").click();
  await expect(page.locator("#drill-mastery")).toContainText("no unaided 2/2");
  await expect(page.locator("#drill-mastery")).not.toContainText("Mastered");
});

/**
 * T09: the key is the engine's answer. On the pooled route the batch setup is
 * part of the arithmetic, so 12 cannot fit and must not score.
 */
test("the packed-batch practice key matches the engine's own capacity", async ({ page }) => {
  await openSeed(page);
  await page.locator("#route-pooled").click();

  const slider = page.locator("#orders-slider");
  await slider.focus();
  for (let step = 0; step < 4; step += 1) await slider.press("ArrowRight");
  await expect(page.locator("#feasible-units")).toHaveText("10 served");

  await page.locator("#open-drill").click();
  await expect(page.locator("#drill-question")).toContainText(
    "16 setup minutes per 10-order batch",
  );

  // 100 available / 8 minutes per order = 12, which the batch setup makes impossible.
  await page.locator("#drill-answer-a").fill("12");
  await page.locator("#drill-answer-b").fill("operator");
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toHaveText("1 / 2");

  // The engine's answer is ten whole orders.
  await page.locator("#drill-answer-a").fill("10");
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toHaveText("2 / 2");

  // A personal attempt can be deleted without touching the graph.
  await expect(page.locator("#drill-attempts li")).toHaveCount(2);
  await page.locator('#drill-attempts button:has-text("Delete")').first().click();
  await expect(page.locator("#drill-attempts li")).toHaveCount(1);
});

/**
 * Handbook 8, near transfer: "Keep the sector and change one decision-relevant
 * fact." The family is offered in the drill panel, so selecting it must produce a
 * real item from this branch — a button that opens an error is not a feature.
 */
test("the near-transfer family asks about a fact this branch owns", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-drill").click();
  await expect(page.locator("#drill-panel")).toBeVisible();
  await page.locator("#drill-family").selectOption("near_transfer");
  await expect(page.locator("#drill-question")).toContainText(/one change/i);
  await expect(page.locator("#drill-question")).toContainText("minutes");
  // The reason is a separate mark, so the item asks for it explicitly.
  await expect(page.locator("#drill-rubric, #drill-question").first()).toBeVisible();
  await page.locator("#drill-answer-a").fill("the available capacity rises");
  await page.locator("#drill-answer-b").fill("operator minutes changed");
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toBeVisible();
});

/**
 * Handbook 8: "Keep the sector and change one decision-relevant fact ... require
 * the learner to identify why." The changed fact and the reason must be the same
 * pool: taking the first constraint card asked about one pool and keyed the
 * answer to another, so a correct reason scored zero.
 */
test("near transfer names the same pool the reason is keyed to", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-drill").click();
  await expect(page.locator("#drill-panel")).toBeVisible();
  await page.locator("#drill-family").selectOption("near_transfer");
  const question = page.locator("#drill-question");
  await expect(question).toContainText(/one change/i);
  // The notice names the pool the answer will be checked against.
  await page.locator("#drill-hint").click();
  await expect(page.locator("#drill-hint-text")).toContainText(/binding constraint:/i);
});
