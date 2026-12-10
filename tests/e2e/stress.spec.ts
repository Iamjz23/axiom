import { expect, test } from "@playwright/test";

/**
 * Handbook M5.1: the frozen baseline and the versioned suite produce the same
 * result twice; skipped/inapplicable rows are counted with reasons; the failure
 * cases and both controls are visible.
 */
test("the stress suite runs against the frozen routed baseline and is repeatable", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-ap-routed").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator("#pack-ap-routed").click();
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();

  await page.locator("#run-stress").click();
  const statement = page.locator("#stress-statement");
  await expect(statement).toContainText("scenarios on");
  await expect(statement).toContainText("passed");
  await expect(page.locator("#stress-reviewer_absent")).toHaveAttribute("data-status", "passed");
  await expect(page.locator("#stress-delayed_approval")).toContainText("held");
  await expect(page.locator("#stress-control_normal")).toContainText("reproduces");
  await expect(page.locator("#stress-control_success")).toContainText("served");
  await expect(page.locator("#stress-missing_capacity")).toContainText("stopped safely");
  // The routed week carries no fee, so a buyer scenario has nothing to refuse: it
  // is counted as inapplicable with its reason, never reported as a pass.
  await expect(page.locator("#stress-budget_refusal")).toHaveAttribute("data-status", "inapplicable");
  await expect(page.locator("#stress-budget_refusal")).toContainText("no unit price");
  await expect(page.locator("#stress-incumbent_response")).toHaveAttribute("data-status", "inapplicable");
  const first = await statement.textContent();

  await page.locator("#run-stress").click();
  await expect(statement).toHaveText(first ?? "");
});
