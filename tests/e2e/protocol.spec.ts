import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook section 8, "Field experience protocol" and the field-usefulness gate:
 * the five rubric marks, the binding-constraint rule, the unanswered question, the
 * next observation, and commercial outcomes kept apart from practice credit.
 *
 * The session content is human; what the product owes is that the protocol cannot
 * be scored before it is run, and that a fluent four-of-five without the binding
 * constraint is reported as not a pass.
 */
test("the field protocol cannot be scored until it is run", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-protocol").click();
  await expect(page.locator("#field-protocol")).toBeVisible();

  await page.locator("#protocol-score").click();
  await expect(page.locator("#protocol-error")).toContainText("not finished");
  await expect(page.locator("#protocol-error")).toContainText("1 · One real decision");

  await page.locator("#protocol-decision").fill("AP exception desk; posting saved 2026-12-07.");
  await page.locator("#protocol-cases").fill("Ordinary: EXC-2055 released in 4 min. Hold: EXC-2061.");
  await page.locator("#protocol-cohort").fill("Next ten duplicate-flag exceptions before the cutoff.");
  await page.locator("#protocol-freeze").fill("Frozen run run_123; stop on any unapproved release.");
  await page.locator("#protocol-score").click();
  await expect(page.locator("#protocol-error")).toHaveCount(0);
  await expect(page.locator("#protocol-record")).toBeVisible();
});

test("four marks without the binding constraint is not a pass", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-protocol").click();
  for (const id of ["decision", "cases", "cohort", "freeze"]) {
    await page.locator(`#protocol-${id}`).fill("recorded");
  }
  // Four elements named, the binding constraint not among them.
  for (const element of ["payer_or_output", "accountable_handoff", "alternative_tradeoff", "reversing_observation"]) {
    await page.locator(`#rubric-${element}`).check();
  }
  await page.locator("#protocol-score").click();
  const verdict = page.locator("#protocol-verdict");
  await expect(verdict).toHaveAttribute("data-passed", "false");
  await expect(verdict).toContainText("not a pass");

  // Naming the constraint as well makes it five of five, and a pass.
  await page.locator("#rubric-binding_constraint").check();
  await page.locator("#protocol-score").click();
  await expect(verdict).toHaveAttribute("data-passed", "true");
  await expect(verdict).toContainText("Passed");
});

test("the commercial outcome is recorded separately from the practice result", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-protocol").click();
  for (const id of ["decision", "cases", "cohort", "freeze"]) {
    await page.locator(`#protocol-${id}`).fill("recorded");
  }
  await page.locator("#protocol-outcome").selectOption("no response");
  await page.locator("#protocol-score").click();
  await expect(page.locator("#protocol-commercial")).toContainText("no response");
  await expect(page.locator("#protocol-commercial")).toContainText("not practice credit");
});
