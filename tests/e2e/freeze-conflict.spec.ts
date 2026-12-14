import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook M1.3 / finding F01: in two ordinary tabs the baseline can move
 * between display and freeze. The old panel re-read the baseline revision and
 * submitted comparison rows captured from an earlier render, so a frozen run
 * recorded 15-versus-15 against a baseline that now served 2.
 *
 * The freeze now resolves both snapshots through a preview, renders the numbers
 * from those snapshots, and refuses to write when the screen no longer matches
 * the saved pair.
 */
test("a baseline saved in another tab forces a recompute before the freeze", async ({
  page,
  context,
}) => {
  await openSeed(page);
  await page.locator("#fork-name").fill("Faster print");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  // Tab A displays the fork against the baseline (both still 12 minutes/order).
  await page.locator("#compare-button").click();
  await expect(page.locator("#compare-panel")).toBeVisible();
  await expect(page.locator("#sweep-summary")).toBeVisible();

  // Tab B changes the baseline and saves a new revision.
  const second = await context.newPage();
  await visitProof(second);
  await expect(second.locator('[data-hydrated="true"]')).toBeVisible();
  // The option labels carry the branch role ("Baseline · baseline"), so select
  // the root branch by id rather than by display text.
  const baselineId = await second.evaluate(async () => {
    const stored = localStorage.getItem("axiom:blueprint") ?? "";
    const response = await fetch(`/api/blueprints/${stored}`);
    const detail = await response.json();
    return detail.branches.find((branch: { parent_id: string | null }) => branch.parent_id === null).id;
  });
  await second.locator("#branch-select").selectOption(baselineId);
  await expect(second.locator("#branch-select")).toHaveValue(baselineId);
  await second.getByRole("article", { name: /Process: Print labels/ }).click();
  await second.locator("#field-active-minutes").fill("60");
  await expect(second.locator("#save-state")).toHaveText("Saved");
  await expect(second.locator("#feasible-units")).toHaveText("1 served");

  // Tab A freezes the stale screen. It must recompute and refuse to record the
  // 12-minute result against revision 1.
  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#compare-recomputed")).toContainText(/differ|saved revisions/);
  await expect(page.locator("#decision-run")).toHaveCount(0);

  // The second freeze records exactly the recomputed pair.
  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#decision-run")).toContainText(
    /verified by local replay|historical/,
  );

  const runs = await page.evaluate(async () => {
    const stored = localStorage.getItem("axiom:blueprint");
    const response = await fetch(`/api/blueprints/${stored}/decision-runs`);
    return (await response.json()).items;
  });
  expect(runs).toHaveLength(1);
  expect(runs[0].baseline_rev).toBe(1);
  expect(runs[0].candidate_rev).toBe(0);
  expect(runs[0].input_fingerprint).toBe(runs[0].output.input_fingerprint);
  expect(runs[0].verification_status).not.toBe("mismatch");
  const served = runs[0].output.rows.find(
    (row: { label: string }) => row.label === "Served units",
  );
  expect(served.left).toBe("1");
  expect(served.right).toBe("6");
});
