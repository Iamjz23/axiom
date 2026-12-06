import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * T04: a mistaken graph edit is reversible (20 entries; a slider drag is one),
 * and the pool view names the binding pool and the zero-capacity states.
 */
test("a graph edit can be undone and a slider drag is one entry", async ({ page }) => {
  await openSeed(page);
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await expect(page.locator("#field-active-minutes")).toHaveValue("12");
  await page.locator("#field-active-minutes").fill("15");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator("#undo-edit").click();
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await expect(page.locator("#field-active-minutes")).toHaveValue("12");
  await page.locator("#redo-edit").click();
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await expect(page.locator("#field-active-minutes")).toHaveValue("15");

  // A drag across three values is one entry, not three.
  const slider = page.locator("#orders-slider");
  await slider.focus();
  for (let step = 0; step < 3; step += 1) await slider.press("ArrowRight");
  await expect(page.locator("#requested-load")).toContainText("9 orders");
  await page.locator("#undo-edit").click();
  await expect(page.locator("#requested-load")).toContainText("6 orders");

  // Structural edits are reversible too.
  await page.locator("#add-process").click();
  await expect(page.getByRole("article", { name: /Process:/ })).toHaveCount(2);
  await page.locator("#undo-edit").click();
  await expect(page.getByRole("article", { name: /Process:/ })).toHaveCount(1);
});

test("the pool view names contributors and zero capacity, and gate provenance persists", async ({
  page,
}) => {
  await openSeed(page);
  await expect(page.locator("#pool-contributors")).toContainText("operator");
  await page.getByRole("article", { name: /Constraint: Operator time/ }).click();
  await page.locator("#field-available-minutes").fill("0");
  await expect(page.locator('[data-pool="operator"]')).toContainText("No capacity");

  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#field-gate-reviewer").fill("Shop owner");
  await page.locator("#field-gate-condition").fill("proof approved before print");
  await page.locator("#field-gate-measured").fill("signed proof on file");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await expect(page.locator("#field-gate-reviewer")).toHaveValue("Shop owner");
  await expect(page.locator("#field-gate-measured")).toHaveValue("signed proof on file");
});

test("a card can be selected by keyboard", async ({ page }) => {
  await openSeed(page);
  const card = page.getByRole("article", { name: /Process: Print labels/ });
  await card.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("inspector-body")).toContainText("Printed labels");
  await expect(page.locator("#field-active-minutes")).toHaveValue("12");
});
