import { expect, test } from "@playwright/test";

/**
 * Handbook M4.2: the case shows current practice, a low-tech change and an
 * assisted version, each with a claimant, beneficiary and burden; an ownership
 * change without evidence is rejected; the comparison is allowed to keep current
 * practice, and says so.
 */
test("three designs compete, authority is checked, and retention can win", async ({ page }) => {
  await page.goto("/");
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
  await expect(page.locator("#design-current_practice")).toContainText("15 served");
  await expect(page.locator("#design-low_tech")).toContainText("Rejected");
  await expect(page.locator("#design-low_tech")).toContainText("release authority");
  await expect(page.locator("#design-ai_assisted")).toContainText("unknown");
  await expect(page.locator("#design-comparison")).toContainText("Claimant:");
  await expect(page.locator("#design-comparison")).toContainText("burden:");

  // The rejected design offers no Apply; the assisted one is still a proposal.
  await expect(page.locator("#apply-design-low_tech")).toHaveCount(0);
  await page.locator("#apply-design-ai_assisted").click();
  await expect(page.getByRole("article", { name: /Process: Machine draft/ })).toBeVisible();
});
