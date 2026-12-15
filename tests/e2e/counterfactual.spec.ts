import { visitProof } from "./proof";
import { expect, test, type Page } from "@playwright/test";
import { openSeed } from "./open";

/**
 * W5c.1 / W5c.3 (UX-05): "Try on a branch" from the binding node, the canvas diff
 * of the baseline against the trial, the six truthful verdict states, and the
 * clickable flip points that land on the two neighbouring values.
 *
 * Every wait is on a state the product publishes (a revision, a generation, a
 * badge count); no test sleeps and then hopes a stale result has gone.
 */

async function fork(page: Page, name: string): Promise<void> {
  await page.locator("#fork-name").fill(name);
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");
}

async function selectPool(page: Page, name: RegExp): Promise<void> {
  await page.getByRole("article", { name }).click();
  await expect(page.locator("#inspector")).toBeVisible();
}

async function openTrial(page: Page, pool: RegExp): Promise<void> {
  await selectPool(page, pool);
  await expect(page.locator("#try-on-branch")).toBeEnabled();
  await page.locator("#try-on-branch").click();
  await expect(page.locator("#counterfactual-panel")).toBeVisible();
  await expect(page.locator("#cf-state")).toBeVisible();
}

async function totalsMatchStripRevision(page: Page): Promise<void> {
  return expect
    .poll(async () => {
      const pending = await page.locator("#cf-totals").getAttribute("data-pending");
      if (pending !== "false") return "pending";
      const strip = await page.locator("#strip-run-status").getAttribute("data-rev");
      const totals = await page.locator("#cf-totals").getAttribute("data-revision");
      return `${strip}|${totals}`;
    })
    .toMatch(/^(\d+)\|\1$/);
}

test("the routed exception trial: chosen, then held by the reviewer pool", async ({ page }) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-ap-routed").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator("#pack-ap-routed").click();
  await expect(page.locator("#feasible-units")).toHaveText("8 released");

  // The reviewer pool is the binding node; only it offers the trial.
  await selectPool(page, /Constraint: Reviewer minutes/);
  await expect(page.locator("#try-on-branch")).toBeEnabled();
  await page.locator("#try-on-branch").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#counterfactual-panel")).toBeVisible();

  // The card states the four facts beside the verdict.
  await expect(page.locator("#cf-state")).toHaveAttribute("data-state", "comparable");
  await expect(page.locator("#cf-decisive-pool")).toContainText("reviewer");
  await expect(page.locator("#cf-denominator")).toContainText("10 invoice exceptions / week");
  await expect(page.locator("#cf-reversal")).toContainText("first behind at 5 exceptions");
  await expect(page.locator("#cf-basis")).toContainText("Basis:");

  // The overlay counts the trial's own difference; a fresh fork differs only by
  // the arm mix this test is about to change, so it starts empty.
  await expect(page.locator("#board-diff")).toBeVisible();
  await expect(page.locator("#board-diff")).toHaveAttribute("data-changed", "0");

  // Clicking a flip point shows the two neighbouring values and names the input.
  await page.locator("#cf-flip-5").click();
  await expect(page.locator("#cf-flip-input")).toContainText("Exception mix on");
  await expect(page.locator("#cf-flip-left")).toHaveAttribute("data-value", "4");
  await expect(page.locator("#cf-flip-right")).toHaveAttribute("data-value", "5");
  await expect(page.locator("#cf-flip-left")).toContainText("At 4 exceptions");
  await expect(page.locator("#cf-flip-right")).toContainText("At 5 exceptions");

  // Choose five exceptions: the faster standard arm no longer avoids the
  // exception arm, and the reviewer pool overflows.
  await page.locator("#cf-flip-right").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect
    .poll(async () => page.locator("#cf-overflow").textContent())
    .toContain("35 of 19");
  await expect(page.locator("#cf-overflow")).toContainText("reviewer");
  await expect(page.locator("#cf-flip-applied")).toContainText("Exception mix");
  // The trial still has its own pinned control, not a matched parent: 8/2 vs 5/5.
  await expect(page.locator("#cf-state")).toHaveAttribute("data-state", "unpaired");
  await expect(page.locator("#cf-state")).toHaveAttribute("data-leader", "undetermined");
  await expect(page.locator("#cf-state-message")).toContainText("not the saved parent");
  await expect(page.locator("#cf-totals-table thead")).toContainText("Pinned route");
  await expect(page.locator("#cf-totals-table tbody tr[data-row='Released cases'] td")).toHaveText(["6", "5", "\u2014"]);
  await expect(page.locator("#cf-reversal")).toContainText("Counts only");
  await expect(page.locator("#cf-conditional")).toHaveCount(0);
  await totalsMatchStripRevision(page);

  // The changed split is a visible changed card and a changed assumption list.
  await expect(page.locator("#board-diff")).toHaveAttribute("data-changed", "1");
  await expect(page.locator('[data-id="apr-apr-split"] .card__diff')).toContainText("Changed");
  await expect(page.locator("#cf-cards")).toContainText("1 changed");

  // The reversible path: back to the baseline, then the trial branch is still in
  // the branch selector with the chosen mix saved.
  const trialId = await page.locator("#branch-select").inputValue();
  const baselineId = await page
    .locator("#branch-select option")
    .filter({ hasText: "· baseline" })
    .first()
    .getAttribute("value");
  await page.locator("#cf-back-baseline").click();
  await expect(page.locator("#counterfactual-panel")).toBeHidden();
  await expect(page.locator("#branch-select")).toHaveValue(baselineId ?? "");
  await page.locator("#branch-select").selectOption(trialId);
  await expect(page.locator("#feasible-units")).toContainText("released");
  await page.getByRole("article", { name: /Split: Route by receipt match/ }).click();
  await expect(page.locator("#field-split-standard")).toHaveValue("5");
  await expect(page.locator("#field-split-exception")).toHaveValue("5");
});

test("a serial trial shows the diff, the changed assumption and the flip pair", async ({ page }) => {
  await openSeed(page);
  await fork(page, "Faster print");

  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#field-prov-activeSeconds").selectOption("assumed");
  await page.locator("#field-active-minutes").fill("6");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await openTrial(page, /Constraint: Operator time/);
  await expect(page.locator("#cf-state")).toHaveAttribute("data-state", "comparable");
  await expect(page.locator("#cf-decisive-pool")).toContainText("operator");
  await expect(page.locator("#cf-denominator")).toHaveText("6 orders / week · CAD · unnamed cohort");
  await expect(page.locator("#cf-reversal")).toContainText("First reversal");
  await expect(page.locator("#cf-displaced")).toContainText("Print labels");

  // The canvas labels the changed card and the legend states the counts.
  await expect(page.locator("#board-diff")).toHaveAttribute("data-changed", "1");
  await expect(page.locator("#board-diff")).toHaveAttribute("data-added", "0");
  await expect(page.locator("#board-diff")).toHaveAttribute("data-removed", "0");
  await expect(page.locator('[data-id="print"] .card__diff')).toContainText("Changed");
  await expect(page.locator("#board-diff .diff-legend__keys")).toContainText("Changed");

  // The changed assumption names the field and both values.
  await expect(page.locator("#cf-assumptions")).toContainText("Print labels");
  await expect(page.locator("#cf-assumptions")).toContainText("active time: 12 min → 6 min");

  // The flip point lands on the two neighbouring requested volumes.
  await page.locator("#cf-flip-9").click();
  await expect(page.locator("#cf-flip-input")).toContainText("Requested units on");
  await expect(page.locator("#cf-flip-left")).toHaveAttribute("data-value", "8");
  await expect(page.locator("#cf-flip-right")).toHaveAttribute("data-value", "9");
  await expect(page.locator("#cf-flip-left")).toContainText("a tie");
  await expect(page.locator("#cf-flip-right")).toContainText("the trial wins");

  await page.locator("#cf-flip-right").click();
  await expect(page.locator("#orders-slider")).toHaveValue("9");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#cf-flip-applied")).toContainText("Requested units on");
  await totalsMatchStripRevision(page);

  // Back to the baseline and return: the trial branch keeps the chosen volume.
  const trialId = await page.locator("#branch-select").inputValue();
  const baselineId = await page
    .locator("#branch-select option")
    .filter({ hasText: "· baseline" })
    .first()
    .getAttribute("value");
  await page.locator("#cf-back-baseline").click();
  await expect(page.locator("#counterfactual-panel")).toBeHidden();
  await expect(page.locator("#branch-select")).toHaveValue(baselineId ?? "");
  await page.locator("#branch-select").selectOption(trialId);
  await expect(page.locator("#orders-slider")).toHaveValue("9");
});

test("an incomplete graph names the smallest missing measurement and ghosts the removed card", async ({
  page,
}) => {
  await openSeed(page);
  await fork(page, "Missing outcome");

  await page.getByRole("article", { name: /Economics: Shop contribution/ }).click();
  await page.locator("#delete-node").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator(".react-flow__node[data-id='score']")).toHaveCount(0);

  await openTrial(page, /Constraint: Operator time/);
  await expect(page.locator("#cf-state")).toHaveAttribute("data-state", "incomplete_graph");
  await expect(page.locator("#cf-missing")).toContainText("An outcome card naming who pays on Missing outcome");
  await expect(page.locator("#cf-owner")).toContainText("the branch author");

  // The baseline's removed card is ghosted in place, and the toggle hides it.
  await expect(page.locator("#board-diff")).toHaveAttribute("data-removed", "1");
  const ghost = page.locator('#board .react-flow__node[data-id="score"] .readonly-card--ghost');
  await expect(ghost).toBeVisible();
  await expect(ghost).toContainText("Removed");
  // The read-only baseline board keeps its own score card; only the ghost on the
  // candidate canvas is toggled.
  await expect(page.locator('#baseline-board .react-flow__node[data-id="score"]')).toHaveCount(1);
  await expect(page.locator("#baseline-toggle")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#baseline-toggle").click();
  await expect(page.locator("#baseline-toggle")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator('#board .react-flow__node[data-id="score"]')).toHaveCount(0);
  await page.locator("#baseline-toggle").click();
  await expect(ghost).toBeVisible();
});

test("an unknown buyer threshold names the deadline and its owner", async ({ page }) => {
  await openSeed(page);
  await fork(page, "No deadline");

  await page.getByRole("article", { name: /Demand: Shelf-label orders/ }).click();
  await page.locator("#field-buyer-max-days").fill("");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await openTrial(page, /Constraint: Operator time/);
  await expect(page.locator("#cf-state")).toHaveAttribute("data-state", "unknown_buyer_threshold");
  await expect(page.locator("#cf-missing")).toContainText(
    "The buyer's maximum acceptable delivery days on No deadline",
  );
  await expect(page.locator("#cf-owner")).toContainText("Shop owner");
});

test("a tie is a valid answer, and a parked comparison is distinct from it", async ({ page }) => {
  await openSeed(page);
  await fork(page, "Tie trial");
  await openTrial(page, /Constraint: Operator time/);

  await expect(page.locator("#cf-state")).toHaveAttribute("data-state", "tie");
  await expect(page.locator("#cf-state-message")).toContainText("tie");
  await expect(page.locator("#cf-missing")).toHaveCount(0);
  await expect(page.locator("#cf-no-flip")).toBeVisible();
  await expect(page.locator("#cf-flips button")).toHaveCount(0);
  await expect(page.locator("#board-diff")).toHaveAttribute("data-added", "0");
  await expect(page.locator("#board-diff")).toHaveAttribute("data-removed", "0");
  await expect(page.locator("#board-diff")).toHaveAttribute("data-changed", "0");

  await page.locator("#cf-pause").click();
  await expect(page.locator("#cf-state")).toHaveAttribute("data-state", "paused");
  await expect(page.locator("#cf-state-message")).toContainText("paused");
  await expect(page.locator("#cf-paused-note")).toBeVisible();
  await page.locator("#cf-pause").click();
  await expect(page.locator("#cf-state")).toHaveAttribute("data-state", "tie");

  await page.locator("#cf-close").click();
  await expect(page.locator("#counterfactual-panel")).toBeHidden();
  await expect(page.locator("#board-diff")).toHaveCount(0);
});
