import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";

/**
 * Handbook M4.2 and D-38: the case shows current practice, a low-tech change and
 * an assisted version, each with a claimant, beneficiary and burden and with
 * every ratio labelled as an assumption. The assisted design pays for the
 * reviewer's check, the handoff and machine retries. An ownership change without
 * evidence is rejected; the comparison is allowed to keep current practice. The
 * assisted design is applied on a fork, not on the live branch.
 */
test("three designs compete, authority is checked, assumptions are labelled and retention can win", async ({
  page,
}) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-ap-exception").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator("#pack-ap-exception").click();
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();

  await page.locator("#compare-designs").click();
  await expect(page.locator("#designs-statement")).toContainText("Current practice wins");
  await expect(page.locator("#designs-statement")).toContainText("release authority");
  await expect(page.locator("#designs-statement")).toContainText("Every ratio is a labelled assumption");
  await expect(page.locator("#design-current_practice")).toContainText("15 served");
  await expect(page.locator("#design-low_tech")).toContainText("Rejected");
  await expect(page.locator("#design-low_tech")).toContainText("release authority");
  await expect(page.locator("#design-ai_assisted")).toContainText("unknown");
  await expect(page.locator("#design-comparison")).toContainText("Claimant:");
  await expect(page.locator("#design-comparison")).toContainText("burden:");
  // Current practice states it applies no ratio; the assisted design carries the
  // retry and handoff assumptions it must replace with local evidence.
  await expect(page.locator("#design-assumptions-current_practice")).toContainText(
    "No ratio is assumed",
  );
  await expect(page.locator("#design-assumptions-ai_assisted")).toContainText("Ratios and basis:");
  await expect(page.locator("#design-assumptions-ai_assisted")).toContainText("Assumption:");
  await expect(page.locator("#design-assumptions-ai_assisted")).toContainText("retried");
  await expect(page.locator("#design-assumptions-ai_assisted")).toContainText("handoff");

  // The rejected design offers no Apply; the assisted one is still a proposal
  // and writes itself to a child branch.
  await expect(page.locator("#apply-design-low_tech")).toHaveCount(0);
  await page.locator("#apply-design-ai_assisted").click();
  await expect(page.locator("#mechanism-status")).toContainText("forked br_");
  await expect(page.getByRole("article", { name: /Process: Machine draft/ })).toBeVisible();
});
