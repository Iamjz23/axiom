import { expect, test, type Page } from "@playwright/test";
import { openSeed } from "./open";

/**
 * W5c.2 / D-33: the comparison's sensitivity picker runs a bounded sweep in a
 * module worker, labels the last confirmed result with its revision, refuses to
 * freeze until that confirmation matches the graph on screen, and states the
 * minutes-at-same-completions sentence the handbook asks for.
 */

async function openFasterComparison(page: Page): Promise<void> {
  await openSeed(page);
  await page.locator("#fork-name").fill("Faster print");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#field-active-minutes").fill("6");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator("#compare-button").click();
  await expect(page.locator("#compare-panel")).toBeVisible();
  await expect(page.locator("#sweep-block")).toBeVisible();
}

test("the sensitivity picker names its input, scope, cohort and objective", async ({ page }) => {
  await openFasterComparison(page);
  // The automatic sweep has confirmed against the graph on screen.
  await expect(page.locator("#sweep-generation")).toContainText(/confirmed at revision \d+/);
  await expect(page.locator("#freeze-comparison")).toBeEnabled();

  await expect(page.locator("#sweep-input option")).toHaveCount(3);
  await expect(page.locator("#sweep-objective option")).toHaveCount(3);
  await expect(page.locator("#sweep-block")).toContainText("Held constant:");
  await expect(page.locator("#sweep-block")).toContainText(
    "Held constant: unnamed cohort \u00b7 unnamed unit of work \u00b7 CAD.",
  );

  // A pool-minutes sweep names the pool it moves.
  await page.locator("#sweep-input").selectOption("availableMinutes");
  await expect(page.locator("#sweep-pool")).toBeVisible();
  await expect(page.locator("#sweep-pool")).toContainText("operator");
  await page.locator("#sweep-range-min").fill("40");
  await page.locator("#sweep-range-max").fill("60");
  await page.locator("#sweep-run").click();
  await expect(page.locator("#sweep-generation")).toHaveAttribute("data-status", "confirmed");
  await expect(page.locator("#sweep-table thead tr")).toContainText("minutes available");
  await expect(page.locator("#sweep-coverage")).toContainText("minutes available");

  // A process-minutes sweep names the process card.
  await page.locator("#sweep-input").selectOption("activeMinutes");
  await expect(page.getByLabel("Process card")).toBeVisible();
  await expect(page.getByLabel("Process card")).toHaveValue("print");
  await page.locator("#sweep-range-min").fill("0");
  await page.locator("#sweep-range-max").fill("12");
  await page.locator("#sweep-run").click();
  await expect(page.locator("#sweep-generation")).toHaveAttribute("data-status", "confirmed");
  await expect(page.locator("#sweep-table thead tr")).toContainText("minutes per case");

  // Branch scope and bounded range are explicit controls.
  await page.getByLabel("Branch scope").selectOption("right");
  await expect(page.getByLabel("Branch scope")).toHaveValue("right");
  await page.locator("#sweep-objective").selectOption("contribution");
  await page.locator("#sweep-run").click();
  await expect(page.locator("#sweep-generation")).toHaveAttribute("data-status", "confirmed");
});

test("a capped range states its coverage and the owner can cancel the sweep", async ({ page }) => {
  await openFasterComparison(page);
  await page.locator("#sweep-range-min").fill("0");
  await page.locator("#sweep-range-max").fill("900");
  await page.locator("#sweep-run").click();
  await expect(page.locator("#sweep-generation")).toHaveAttribute("data-status", "confirmed");

  // A 901-value range is capped at 400 points; the panel states the interval it
  // actually covered and the number it omitted rather than implying a full sweep.
  await expect(page.locator("#sweep-coverage")).toContainText("0\u2013399");
  await expect(page.locator("#sweep-coverage")).toContainText("501 requested value(s) omitted");
  await expect(page.locator("#sweep-limits")).toContainText("left 501 unswept");
  await expect(page.locator("#freeze-comparison")).toBeEnabled();

  // Cancelling withdraws the confirmation, so Freeze closes until a new result
  // confirms against the same graph.
  await page.locator("#sweep-cancel").click();
  await expect(page.locator("#sweep-generation")).toHaveAttribute("data-status", "cancelled");
  await expect(page.locator("#sweep-generation")).toContainText(/Last confirmed generation \d+ at revision \d+/);
  await expect(page.locator("#freeze-comparison")).toBeDisabled();

  await page.locator("#sweep-run").click();
  await expect(page.locator("#sweep-generation")).toHaveAttribute("data-status", "confirmed");
  await expect(page.locator("#freeze-comparison")).toBeEnabled();
  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#decision-run")).toContainText("Frozen run");
});

test("the routed sweep states the minutes-at-same-completions sentence", async ({ page }) => {
  await openSeed(page);
  // Ten cases: the handbook fixture's volume.
  const slider = page.locator("#orders-slider");
  await slider.focus();
  for (let step = 0; step < 4; step += 1) await slider.press("ArrowRight");
  // Ten requested, eight served at the seed's twelve minutes a case.
  await expect(page.locator("#feasible-units")).toHaveText("8 served");

  // The old route is three minutes a case, the standard arm one, the exception
  // arm six; sixty operator minutes is the handbook's capacity.
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#field-active-minutes").fill("3");
  await page.locator("#fork-name").fill("Routed sentence");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#add-decision").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.getByRole("article", { name: /Constraint: Operator time/ }).click();
  await page.locator("#field-available-minutes").fill("60");
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#field-active-minutes").fill("1");
  await page.getByRole("article", { name: /Process: Exception path/ }).click();
  await page.locator("#field-active-minutes").fill("6");
  await page.getByRole("article", { name: /Split: Route by receipt match/ }).click();
  await page.locator("#field-split-standard").fill("10");
  await page.locator("#field-split-exception").fill("0");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.locator("#compare-button").click();
  await expect(page.locator("#compare-panel")).toBeVisible();
  await expect(page.locator("#sweep-block")).toBeVisible();
  const sentence = page.locator('[data-sentence="minutes-at-same-completions"]');
  await expect(sentence).toBeVisible();
  await expect(sentence).toHaveText(
    "This redesign saves five operator minutes at three exceptions, ties at four, and costs five at five.",
  );
  await expect(page.locator("#sweep-coverage")).toContainText("0 other exception count(s) omitted");
});
