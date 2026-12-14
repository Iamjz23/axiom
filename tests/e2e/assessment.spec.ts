import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook M7.1: close, reload, open another case and return. The original
 * answer, selected outcome and score stay attributable to their own case, and an
 * assessment can be amended without touching another case.
 */
test("an assessment survives a close, a reload and another case", async ({ page, context }) => {
  await openSeed(page);
  await page.locator("#predict-button").click();
  await page.locator("#predict-serves").click();
  await page.locator("#assessment-score").selectOption("4");
  await page.locator("#assessment-binding").check();
  await page.locator("#assessment-help").fill("calculator");
  await page.locator("#record-assessment").click();
  await expect(page.locator("#assessment-status")).toHaveText("recorded");
  const history = page.locator("#assessment-history");
  await expect(history).toContainText("score 4");
  const assessmentId = await history.locator("li[data-assessment]").first().getAttribute("data-assessment");

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#predict-button").click();
  await page.locator("#predict-serves").click();
  await expect(page.locator("#assessment-history")).toContainText("score 4");

  // Amend the score on return; the same record is updated, not duplicated, and
  // the first score stays attributable.
  await page.locator("#amend-score-" + assessmentId).selectOption("5");
  await expect(page.locator("#assessment-history")).toContainText("score 5");
  await expect(page.locator("#assessment-history")).toContainText("first score 4");
  await expect(page.locator("#assessment-history li[data-assessment]")).toHaveCount(1);

  // A closed tab and a new one in the same browser keep the session and record.
  const reopened = await context.newPage();
  await visitProof(reopened);
  await expect(reopened.locator('[data-hydrated="true"]')).toBeVisible();
  await reopened.locator("#predict-button").click();
  await reopened.locator("#predict-serves").click();
  await expect(reopened.locator("#assessment-history")).toContainText("score 5");
  await reopened.close();

  // Another case keeps its own (empty) history.
  await page.locator("#open-library").click();
  await page.locator("#pack-ap-exception").click();
  await page.locator("#predict-button").click();
  await expect(page.locator("#assessment-history")).toHaveCount(0);
});