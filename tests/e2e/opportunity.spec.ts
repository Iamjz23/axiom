import { expect, test } from "@playwright/test";
import { openAccounting } from "./open";

/**
 * T11: the accounting route carries no fictional margin; two redesigns are
 * listed and one is held pending evidence. A fork is a manual button.
 */
test("an accounting packet can name two redesigns without inventing a margin", async ({ page }) => {
  await openAccounting(page);
  await expect(page.locator("#contribution")).toHaveText("unknown");

  await page.locator("#open-opportunities").click();
  await expect(page.locator("#opportunity-panel")).toBeVisible();

  await page.locator("#opp-mechanism").fill("Structured intake form");
  await page.locator("#opp-rival").fill("The case key is fine; the checklist wording is unclear.");
  await page.locator("#opp-next").fill("Time consecutive clean forms, including incomplete ones.");
  await page.locator("#opp-stop").fill("Fewer than two clean forms in the sample.");
  await page.locator("#opp-sample").selectOption("available");
  await page.locator("#opp-minutes").fill("45");
  await page.locator("#opp-owner").fill("Clerk");
  await page.locator("#opp-case-base").fill("12");
  await page.locator("#opp-add").click();

  await page.locator("#opp-mechanism").fill("Normalize the portal case key");
  await page.locator("#opp-rival").fill("The signed schedule may simply be absent at first check.");
  await page.locator("#opp-next").fill("Locate the signed schedule at 09:00 for the same case.");
  await page.locator("#opp-stop").fill("The signed file is not present before the cutoff.");
  await page.locator("#opp-sample").selectOption("unknown");
  await page.locator("#opp-minutes").fill("30");
  await page.locator("#opp-add").click();

  const items = page.locator("#opportunity-list li[data-candidate]");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toHaveAttribute("data-status", "ready");
  await expect(items.nth(1)).toHaveAttribute("data-status", "check_first");
  await expect(items.nth(1)).toContainText("Check first");

  await items.nth(0).getByRole("button", { name: "Fork this design" }).click();
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  await items.nth(1).getByRole("button", { name: "Fork this design" }).click();
  await expect(page.locator("#branch-select option")).toHaveCount(3);
  await page.getByRole("button", { name: "Close" }).click();

  await page.locator("#open-export").click();
  await expect(page.locator("#export-preview")).toContainText("selling price is unknown");
  await expect(page.locator("#export-preview")).not.toContainText("CAD 0");
});
