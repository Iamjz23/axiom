import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Drift D-23 / handbook M1.3: "Unavailable historical version -> show the
 * signed-off historical display with its replay status, without rewriting
 * history."
 *
 * Freeze a run, change the baseline it was compared against, then open the
 * recorded run. It must rebuild the comparison from what was STORED (the old
 * values, the revision pair, the replay status, the versions), label itself
 * historical, and leave the recorded run byte-for-byte unchanged.
 */
test("a recorded run opens as a read-only historical comparison with its old values", async ({
  page,
}) => {
  await openSeed(page);

  // A fork that prints in six minutes instead of twelve. Both serve six orders
  // today; the baseline will be changed below so the live numbers move.
  await page.locator("#fork-name").fill("Faster print");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  const forkId = await page.locator("#branch-select").inputValue();
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#field-active-minutes").fill("6");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  // Freeze the comparison and keep the run id.
  await page.locator("#compare-button").click();
  await expect(page.locator("#compare-panel")).toBeVisible();
  const liveServed = page.locator('[data-row="Served units"] td');
  await expect(liveServed.nth(0)).toHaveText("6");
  await expect(liveServed.nth(1)).toHaveText("6");
  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#decision-run")).toContainText("Frozen run");
  const frozenText = (await page.locator("#decision-run").textContent()) ?? "";
  const runId = /run_[a-z0-9]+/.exec(frozenText)?.[0];
  expect(runId).toBeTruthy();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.locator("#compare-panel")).toHaveCount(0);

  const readRuns = () =>
    page.evaluate(async () => {
      const state = await (await fetch("/api/state")).json();
      const response = await fetch(`/api/blueprints/${state.blueprint.id}/decision-runs`);
      return (await response.json()).items;
    });
  const before = await readRuns();
  expect(before).toHaveLength(1);

  // Edit the baseline: an hour per order, so it now serves one.
  const baselineId = await page.locator("#branch-select option").first().getAttribute("value");
  if (!baselineId || baselineId === forkId) throw new Error("no baseline option");
  await page.selectOption("#branch-select", baselineId);
  await expect(page.locator("#branch-select")).toHaveValue(baselineId);
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#field-active-minutes").fill("60");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#feasible-units")).toHaveText("1 served");

  // Back on the fork, today's comparison shows the edited baseline ...
  await page.selectOption("#branch-select", forkId);
  await expect(page.locator("#branch-select")).toHaveValue(forkId);
  await expect(page.locator("#feasible-units")).toHaveText("6 served");
  await page.locator("#compare-button").click();
  await expect(page.locator("#compare-panel")).toBeVisible();
  await expect(page.locator('[data-row="Served units"] td').nth(0)).toHaveText("1");
  await expect(page.locator("#historical-run")).toHaveCount(0);

  // ... while the recorded run opens with the numbers it was frozen with.
  await page.locator(`#open-${runId}`).click();
  const historical = page.locator("#historical-run");
  await expect(historical).toBeVisible();
  await expect(historical).toHaveAttribute("data-run-view", runId!);
  await expect(historical).toContainText("Historical run");
  await expect(historical).toContainText(/revision \d+ → revision \d+/);
  await expect(historical.locator("#historical-notice")).toContainText("not recomputed");
  await expect(historical.locator("#historical-versions")).toContainText("Engine");
  await expect(historical.locator("#historical-versions")).toContainText("axiom-run-policy/5");
  // The replay status is stated; it is never silently "verified" or hidden.
  const status = historical.locator("#historical-status");
  await expect(status).toContainText(/verified by local replay|historical: not replayed/);
  await expect(status).not.toContainText("MISMATCH");
  const oldServed = historical.locator('[data-historical-row="Served units"] td');
  await expect(oldServed.nth(0)).toHaveText("6");
  await expect(oldServed.nth(1)).toHaveText("6");
  await expect(historical.locator("#historical-coverage")).toContainText("Tested");
  await expect(historical.locator("#historical-coverage")).toContainText("omitted");
  // The live table still shows the edited baseline underneath.
  await expect(page.locator('[data-row="Served units"] td').nth(0)).toHaveText("1");

  // Opening changed nothing: the stored run is identical.
  const after = await readRuns();
  expect(after).toEqual(before);

  // The record survives a reload and opens the same way.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#compare-button").click();
  await page.locator(`#open-${runId}`).click();
  await expect(page.locator("#historical-run")).toContainText("Historical run");
  await expect(
    page.locator('#historical-run [data-historical-row="Served units"] td').nth(0),
  ).toHaveText("6");
  await page.locator("#close-historical-run").click();
  await expect(page.locator("#historical-run")).toHaveCount(0);
});
