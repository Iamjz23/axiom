import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";

/**
 * Handbook M4.3: the offer names its buyer, alternative, switching cost,
 * purchase authority, scope and kill question; three shapes compare only under
 * one payer and paid outcome; a changed payer is a separate buyer experiment; a
 * proposed fee adds zero to recorded collections.
 */
test("three offer shapes compare under one payer, and a fee is not a collection", async ({
  page,
}) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-ap-exception").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator("#pack-ap-exception").click();

  await page.locator("#open-export").click();
  await page.locator("#doc-pilot").click();
  await page.locator("#pilot-buyer").fill("Finance function");
  await page.locator("#pilot-alternative").fill("a spreadsheet review");
  await page.locator("#pilot-switching").fill("two days of staff time");
  await page.locator("#pilot-authority").fill("Finance director");
  await page.locator("#pilot-scope").fill("one release queue");
  await page.locator("#pilot-kill").fill("Would the release owner change one gate?");

  await expect(page.locator("#offer-options tbody tr")).toHaveCount(3);
  await page.locator("#compare-offers").click();
  await expect(page.locator("#offer-comparison")).toContainText("3 comparable shape(s)");
  await expect(page.locator("#offer-comparison")).toContainText("0 separate experiment(s)");

  // A different payer is not a row in the same table.
  await page.locator("#offer-payer-recurring").fill("The supplier");
  await page.locator("#compare-offers").click();
  await expect(page.locator("#offer-comparison")).toContainText("1 separate experiment(s)");
  await expect(page.locator("#offer-comparison")).toContainText("separate buyer experiment");

  // Use a priced shape: the memo states the fee and that it is not a collection.
  await page.locator("#offer-fee-diagnostic").fill("1000");
  await page.locator("#use-offer-diagnostic").click();
  const preview = page.locator("#export-preview");
  await expect(preview).toContainText("Question that would kill it: Would the release owner change one gate?");
  await expect(preview).toContainText("The fee adds zero to recorded collections");
  await expect(preview).toContainText(/Fee: .*1,000/);
});
