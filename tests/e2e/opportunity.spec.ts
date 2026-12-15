import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";
import { openAccounting } from "./open";

/**
 * T11 and handbook 2 (P2)/6.5: the shortlist reads a saved comparison and the
 * review state of the decisive claims. Three favourable typed estimates are an
 * input to "check first", never a Ready verdict; recomputing is what moves a
 * candidate, and an identical fork moves it to "parked", not to "ready".
 */
test("an accounting packet can name redesigns without inventing a margin", async ({ page }) => {
  await openAccounting(page);
  await expect(page.locator("#contribution")).toHaveText("unknown");

  await page.locator("#open-opportunities").click();
  await expect(page.locator("#opportunity-panel")).toBeVisible();

  await page.locator("#opp-mechanism").fill("Structured intake form");
  await page.locator("#opp-rival").fill("The case key is fine; the checklist wording is unclear.");
  await page.locator("#opp-next").fill("Time consecutive clean forms, including incomplete ones.");
  await page.locator("#opp-stop").fill("Fewer than two clean forms in the sample.");
  await page.locator("#opp-sample").selectOption("available");
  await page.locator("#opp-metric").selectOption("review_minutes_released");
  await page.locator("#opp-pool").selectOption("reviewer");
  await page.locator("#opp-minutes").fill("45");
  await page.locator("#opp-owner").fill("Clerk");
  await page.locator("#opp-case-low").fill("8");
  await page.locator("#opp-case-base").fill("12");
  await page.locator("#opp-case-high").fill("16");
  await page.locator("#opp-case-unit").fill("reviewer minutes");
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
  // Typed estimates alone cannot be Ready: no saved comparison exists yet.
  await expect(items.nth(0)).toHaveAttribute("data-status", "check_first");
  await expect(items.nth(0)).toContainText("No saved baseline and candidate comparison yet");
  await expect(items.nth(1)).toHaveAttribute("data-status", "check_first");

  // Changing a typed estimate cannot promote it either.
  await page.locator("#opp-case-base").fill("99");
  await expect(items.filter({ hasText: "Structured intake form" })).toHaveAttribute(
    "data-status",
    "check_first",
  );

  // Fork the design, then recompute: an identical copy has no upside.
  await items
    .filter({ hasText: "Structured intake form" })
    .getByRole("button", { name: "Fork this design" })
    .click();
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  await items
    .filter({ hasText: "Structured intake form" })
    .getByRole("button", { name: "Recompute against its baseline" })
    .click();
  await expect(
    items.filter({ hasText: "Structured intake form" }).first(),
  ).toHaveAttribute("data-status", "parked");

  // Make the fork cheaper and recompute: now every common case wins.
  await page.getByRole("button", { name: "Close" }).click();
  await page.getByRole("article", { name: /Process: Reviewer sign-off/ }).click();
  await page.locator("#field-active-minutes").fill("12");
  await page.waitForTimeout(700);
  await page.locator("#open-opportunities").click();
  await items
    .filter({ hasText: "Structured intake form" })
    .getByRole("button", { name: "Recompute against its baseline" })
    .click();
  await expect(
    items.filter({ hasText: "Structured intake form" }).first(),
  ).toHaveAttribute("data-status", "ready");
  await expect(items.filter({ hasText: "Structured intake form" }).first()).toContainText(
    "Every tested case improves",
  );

  // The analogy and two dated scenarios are branch state, not drawer state.
  await page.locator("#opp-analogy").fill("Like a hospital intake form that names its owner.");
  await page.locator("#scenario-0-signal").fill("Posting asks who owns the checklist");
  await page.locator("#scenario-0-comparator").fill("the current posting");
  await page.locator("#scenario-0-threshold").fill("two postings in a month");
  await page.locator("#scenario-0-action").fill("Build the work sample");
  await page.locator("#scenario-0-revisit").fill("2026-12-20");
  await page.locator("#scenario-0-evidence").fill("evidence-1");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.getByRole("button", { name: "Close" }).click();
  await page.locator("#open-export").click();
  await expect(page.locator("#export-preview")).toContainText("selling price is unknown");
  await expect(page.locator("#export-preview")).not.toContainText("CAD 0");
  await page.getByRole("button", { name: "Close" }).click();

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-opportunities").click();
  await expect(page.locator("#opp-analogy")).toHaveValue(
    "Like a hospital intake form that names its owner.",
  );
  await expect(page.locator("#scenario-0-action")).toHaveValue("Build the work sample");
  await expect(page.locator("#scenario-0-revisit")).toHaveValue("2026-12-20");
});
/**
 * Handbook section 9, "Ranking and falsification": the AP prefill route loses on
 * throughput at 42 reviewer minutes, ties at 45 and wins at 48. The shortlist has
 * to be able to rank the case's own metric; a contribution-only selector cannot
 * answer an internal-service case that has no price.
 */
test("the AP prefill route is ranked on throughput, not forced into money", async ({ page }) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-library").click();
  await expect(page.locator("#library-panel")).toBeVisible();
  await page.locator("#pack-ap-exception").click();
  await expect(page.locator("#feasible-units")).toHaveText("15 served");
  await expect(page.locator("#contribution")).toHaveText("unknown");

  await page.locator("#open-opportunities").click();
  await expect(page.locator("#opportunity-panel")).toBeVisible();
  await page.locator("#opp-mechanism").fill("Prefilled evidence");
  await page.locator("#opp-rival").fill("Supplier confirmation arrives after the cutoff.");
  await page.locator("#opp-next").fill("Time the reviewer on ten consecutive exceptions.");
  await page.locator("#opp-stop").fill("Any unapproved release.");
  await page.locator("#opp-sample").selectOption("available");
  await page.locator("#opp-metric").selectOption("throughput");
  await page.locator("#opp-condition").selectOption("authorized_release");
  await page.locator("#opp-owner").fill("AP lead");
  await page.locator("#opp-add").click();

  const item = page.locator("#opportunity-list li[data-candidate]").filter({ hasText: "Prefilled evidence" });
  await expect(item).toHaveAttribute("data-status", "check_first");

  await item.getByRole("button", { name: "Fork this design" }).click();
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  await page.getByRole("button", { name: "Close" }).last().click();

  // The prefill route: four clerk minutes, three reviewer minutes per case.
  await page.getByRole("article", { name: /Process: Match receipt/ }).click();
  await page.locator("#field-active-minutes").fill("4");
  await page.getByRole("article", { name: /Process: Release exception/ }).click();
  await page.locator("#field-active-minutes").fill("3");

  const recompute = async () => {
    await page.locator("#open-opportunities").click();
    await expect(page.locator("#opportunity-panel")).toBeVisible();
    await item.getByRole("button", { name: "Recompute against its baseline" }).click();
  };

  // 42 reviewer minutes: 14 completed against the baseline's 15.
  await recompute();
  await expect(item).toHaveAttribute("data-status", "parked");
  await expect(item).toContainText("No upside");
  await page.getByRole("button", { name: "Close" }).last().click();

  // 45 minutes: a genuine tie is still not a win.
  await page.getByRole("article", { name: /Constraint: Reviewer minutes/ }).click();
  await page.locator("#field-available-minutes").fill("45");
  await recompute();
  await expect(item).toHaveAttribute("data-status", "parked");
  await page.getByRole("button", { name: "Close" }).last().click();

  // 48 minutes: 16 against 15, with an owner, a stop rule and a sample.
  await page.getByRole("article", { name: /Constraint: Reviewer minutes/ }).click();
  await page.locator("#field-available-minutes").fill("48");
  await recompute();
  await expect(item).toHaveAttribute("data-status", "ready");
  await expect(item).toContainText("completed units");

  // A revised input invalidates the stored verdict: it becomes history, not a
  // status that keeps promising a bounded test.
  await page.getByRole("button", { name: "Close" }).last().click();
  await page.getByRole("article", { name: /Process: Match receipt/ }).click();
  await page.locator("#field-active-minutes").fill("9");
  await page.locator("#open-opportunities").click();
  await expect(page.locator("#opportunity-panel")).toBeVisible();
  await expect(item).toHaveAttribute("data-status", "check_first");
  await expect(item).toContainText("stale");
});

/**
 * Handbook 6.5: a Ready verdict reads the review state of the decisive claims.
 * Naming one that no reviewer supports keeps the candidate in check-first, even
 * when every tested case wins on the case's own metric.
 */
test("a named decisive claim that no reviewer supports blocks Ready", async ({ page }) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-library").click();
  await page.locator("#pack-ap-exception").click();
  await expect(page.locator("#feasible-units")).toHaveText("15 served");

  await page.locator("#open-opportunities").click();
  await expect(page.locator("#opportunity-panel")).toBeVisible();
  await page.locator("#opp-claims input").first().check();
  await page.locator("#opp-mechanism").fill("Prefilled evidence");
  await page.locator("#opp-next").fill("Time the reviewer on ten consecutive exceptions.");
  await page.locator("#opp-stop").fill("Any unapproved release.");
  await page.locator("#opp-sample").selectOption("available");
  await page.locator("#opp-metric").selectOption("throughput");
  await page.locator("#opp-condition").selectOption("authorized_release");
  await page.locator("#opp-owner").fill("AP lead");
  await page.locator("#opp-add").click();

  const item = page.locator("#opportunity-list li[data-candidate]").filter({ hasText: "Prefilled evidence" });
  await item.getByRole("button", { name: "Fork this design" }).click();
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  await page.getByRole("button", { name: "Close" }).last().click();

  await page.getByRole("article", { name: /Process: Match receipt/ }).click();
  await page.locator("#field-active-minutes").fill("4");
  await page.getByRole("article", { name: /Process: Release exception/ }).click();
  await page.locator("#field-active-minutes").fill("3");
  await page.getByRole("article", { name: /Constraint: Reviewer minutes/ }).click();
  await page.locator("#field-available-minutes").fill("48");

  await page.locator("#open-opportunities").click();
  await item.getByRole("button", { name: "Recompute against its baseline" }).click();
  // The arithmetic wins at 48 minutes, but the decisive claim has no reviewer.
  await expect(item).toHaveAttribute("data-status", "check_first");
  await expect(item).toContainText("decisive claim");
});

/**
 * Handbook 9 item 5: "Add confidence of inputs as a separate axis from outcome
 * sign." The shortlist must say how well the numbers are known, on its own line,
 * separately from what the verdict says about the outcome.
 */
test("a ranked redesign reports its input confidence beside the verdict", async ({ page }) => {
  await openAccounting(page);
  await page.locator("#open-opportunities").click();
  await expect(page.locator("#opportunity-panel")).toBeVisible();

  await page.locator("#opp-mechanism").fill("Structured intake form");
  await page.locator("#opp-rival").fill("The checklist wording is unclear, not the case key.");
  await page.locator("#opp-next").fill("Time consecutive clean forms, including incomplete ones.");
  await page.locator("#opp-stop").fill("Fewer than two clean forms in the sample.");
  await page.locator("#opp-sample").selectOption("available");
  await page.locator("#opp-metric").selectOption("review_minutes_released");
  await page.locator("#opp-pool").selectOption("reviewer");
  await page.locator("#opp-minutes").fill("45");
  await page.locator("#opp-owner").fill("Clerk");
  await page.locator("#opp-case-low").fill("8");
  await page.locator("#opp-case-base").fill("12");
  await page.locator("#opp-case-high").fill("16");
  await page.locator("#opp-case-unit").fill("reviewer minutes");
  await page.locator("#opp-add").click();

  const item = page.locator("#opportunity-list li[data-candidate]").first();
  // A status needs two saved revisions, so the design is forked first.
  await item.getByRole("button", { name: "Fork this design" }).click();
  await expect(item.getByRole("button", { name: "Recompute against its baseline" })).toBeEnabled();
  await item.getByRole("button", { name: "Recompute against its baseline" }).click();

  const confidence = item.locator("[data-confidence]");
  await expect(confidence).toBeVisible();
  await expect(confidence).toContainText("Input confidence:");
  const level = await confidence.getAttribute("data-level");
  expect(["measured", "mixed", "assumed"]).toContain(level);
  // The line describes the inputs, never the outcome sign.
  await expect(confidence).toContainText(/reviewed|asserted/);
});
