import { expect, test } from "@playwright/test";
import { farCapacity, farCaseFor } from "../../web/src/domain/farTransfer";
import { openSeed } from "./open";

/**
 * Handbook section 8, "Practice that measures transfer": far transfer changes
 * sector and vocabulary while preserving the causal structure, and asks what
 * carries over and which input must be remeasured locally.
 *
 * The expected answers are computed here with the same engine the app uses, so
 * the journey cannot agree with a hand-written key that has drifted.
 */
test("a cross-sector item keeps the mechanism and changes the vocabulary", async ({ page }) => {
  await openSeed(page);
  // The shelf seed anchors the far case at its first process step.
  const farCase = farCaseFor("print|6|order");
  const capacity = farCapacity(farCase);

  await page.locator("#open-drill").click();
  await expect(page.locator("#drill-panel")).toBeVisible();
  await page.locator("#drill-family").selectOption("cross_sector");

  const question = page.locator("#drill-question");
  await expect(question).toContainText(farCase.sector);
  await expect(question).toContainText(`${farCase.availableMinutes} ${farCase.pool}`);
  await expect(page.locator("#drill-context")).toContainText("same mechanism");
  await expect(page.locator("#drill-context")).toContainText(farCase.remeasure);

  // The generated framing is accepted by the server for this family too.
  await page.locator("#drill-suggest").click();
  await expect(page.locator("#drill-lead-in")).toContainText("Another sector has the same shape");

  await page.locator("#drill-answer-a").fill(String(capacity.now));
  await page.locator("#drill-answer-b").fill(farCase.resourceId);
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toHaveText("2 / 2");

  // The changed condition is the far case's own pool, and the answer moves.
  await page.locator("#drill-phase-transfer").click();
  await expect(page.locator("#drill-question")).toContainText("120 more");
  await page.locator("#drill-answer-a").fill(String(capacity.transfer));
  await page.locator("#drill-answer-b").fill(farCase.resourceId);
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toHaveText("2 / 2");
  await expect(page.locator("#drill-mastery")).toContainText("Mastered");
});
