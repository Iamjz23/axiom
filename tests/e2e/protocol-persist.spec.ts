import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * F09: the field-experience protocol is a notebook session record. Close it,
 * reload, reopen: every answer, mark and the scored record are still there.
 */
test("a protocol session is saved and restored after a close and a reload", async ({
  page,
  context,
}) => {
  await openSeed(page);
  await page.locator("#open-protocol").click();
  await expect(page.locator("#field-protocol")).toBeVisible();

  await page.locator("#protocol-decision").fill("Release the duplicate invoice");
  await page.locator("#protocol-cases").fill("Ordinary case released; one hold for a receipt.");
  await page.locator("#protocol-cohort").fill("Next ten eligible exceptions, defined before outcomes.");
  await page.locator("#protocol-freeze").fill("The frozen comparison on this branch; stop on any unapproved release.");
  await page.locator("#rubric-payer_or_output").check();
  await page.locator("#rubric-binding_constraint").check();
  await page.locator("#protocol-unanswered").fill("The scaled cohort");
  await page.locator("#protocol-next-evidence").fill("Next week's export");
  await page.locator("#protocol-outcome").selectOption("paid pilot proposed");
  await page.locator("#protocol-score").click();
  await expect(page.locator("#protocol-verdict")).toBeVisible();
  await page.locator("#save-protocol").click();
  await expect(page.locator("#protocol-save-state")).toContainText("Saved draft at");

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-protocol").click();
  await expect(page.locator("#protocol-decision")).toHaveValue("Release the duplicate invoice");
  await expect(page.locator("#protocol-cases")).toContainText("Ordinary case released");
  await expect(page.locator("#protocol-cohort")).toContainText("Next ten eligible exceptions");
  await expect(page.locator("#rubric-payer_or_output")).toBeChecked();
  await expect(page.locator("#rubric-binding_constraint")).toBeChecked();
  await expect(page.locator("#protocol-unanswered")).toHaveValue("The scaled cohort");
  await expect(page.locator("#protocol-next-evidence")).toHaveValue("Next week's export");
  await expect(page.locator("#protocol-outcome")).toHaveValue("paid pilot proposed");
  await expect(page.locator("#protocol-record")).toBeVisible();

  // Editing after scoring invalidates the record: it described other answers.
  await page.locator("#protocol-decision").fill("Release the duplicate invoice, updated");
  await expect(page.locator("#protocol-record")).toHaveCount(0);
  await page.locator("#save-protocol").click();
  await expect(page.locator("#protocol-save-state")).toContainText("Saved draft at");

  // A closed tab and a new one in the same browser still find the session.
  const reopened = await context.newPage();
  await visitProof(reopened);
  await expect(reopened.locator('[data-hydrated="true"]')).toBeVisible();
  await reopened.locator("#open-protocol").click();
  await expect(reopened.locator("#protocol-decision")).toHaveValue(
    "Release the duplicate invoice, updated",
  );
  await expect(reopened.locator("#protocol-unanswered")).toHaveValue("The scaled cohort");
  await reopened.close();
});
