import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook M6.3 / PROOF-3. Written, not yet run in this environment.
 *
 * A cross-notebook search keeps a failed result beside a favourable one, says
 * "no matching field outcomes" when nothing matches, and the create form refuses
 * an amount in a pattern. Two results counted the same way pool as counts.
 */
test("outcome search spans notebooks, shows losses and names the empty state", async ({ page }) => {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  const here = state.blueprint.id as string;
  const other = await (
    await page.request.post("/api/blueprints", {
      data: {
        title: "Another notebook",
        mode: "business",
        graph: { schema_version: 1, nodes: [], edges: [] },
      },
    })
  ).json();
  const make = (blueprintId: string, extra: Record<string, unknown>) =>
    page.request.post(`/api/blueprints/${blueprintId}/outcomes`, {
      data: {
        title: "Earlier receipt check",
        mechanism: "e2e_collect_earlier",
        sector: "finance operations",
        cohort: "duplicate-flag exceptions",
        unit: "invoice exception",
        scale: "ten cases per week",
        constraint: "reviewer minutes",
        proof_level: "observed",
        pattern: "Moving the check earlier helped only when the receipt already existed.",
        limitations: "Ten synthetic exceptions.",
        measure_key: "reopened_within_14_days",
        period: "2026-Q3",
        ...extra,
      },
    });
  expect((await make(here, { outcome: "failed", title: "Did not hold", numerator: 1, denominator: 2 })).ok()).toBe(true);
  expect(
    (await make(other.blueprint.id, { outcome: "favorable", title: "Held", numerator: 10, denominator: 90 })).ok(),
  ).toBe(true);

  await page.locator("#open-outcomes").click();
  await expect(page.locator("#outcome-panel")).toBeVisible();
  await page.locator("#outcome-mechanism").fill("e2e_collect_earlier");
  await page.locator("#outcome-search-run").click();
  await expect(page.locator("[data-pattern]")).toHaveCount(2);
  await expect(page.locator('[data-outcome="failed"]').first()).toBeVisible();
  await expect(page.locator('[data-outcome="favorable"]').first()).toBeVisible();
  await expect(page.locator("#outcome-pooled")).toContainText("11 of 92");

  await page.locator("#outcome-mechanism").fill("no_such_mechanism");
  await page.locator("#outcome-search-run").click();
  await expect(page.locator("#outcome-empty")).toHaveText("no matching field outcomes");

  // The create form refuses an amount before and after the server sees it.
  await page.locator("#outcome-create-title").fill("Priced pattern");
  await page.locator("#outcome-create-mechanism").fill("e2e_priced");
  await page.locator("#outcome-create-sector").fill("finance operations");
  await page.locator("#outcome-create-cohort").fill("duplicate-flag exceptions");
  await page.locator("#outcome-create-unit").fill("invoice exception");
  await page.locator("#outcome-create-scale").fill("ten cases per week");
  await page.locator("#outcome-create-constraint").fill("reviewer minutes");
  await page.locator("#outcome-create-pattern").fill("It saved $4,200 in one week.");
  await page.locator("#outcome-create-submit").click();
  await expect(page.locator("#outcome-error")).toContainText("Remove");
  await page.locator("#outcome-create-pattern").fill("It helped when the receipt already existed.");
  await page.locator("#outcome-create-submit").click();
  await expect(page.locator("#outcome-notice")).toContainText("saved as a draft");
});
