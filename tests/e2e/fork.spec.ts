import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * T08: a fork is a child at the captured revision. A five-day pooled promise
 * fails a three-day deadline, and the baseline is still one select away.
 */
test("a fork can test a five-day pool against a three-day buyer deadline", async ({ page }) => {
  await openSeed(page);

  const slider = page.locator("#orders-slider");
  await slider.focus();
  for (let step = 0; step < 4; step += 1) await slider.press("ArrowRight");
  await expect(page.locator("#feasible-units")).toHaveText("8 served");

  // This buyer cannot wait more than three days.
  await page.getByRole("article", { name: /Demand: Shelf-label orders/ }).click();
  await page.locator("#field-buyer-max-days").fill("3");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.locator("#fork-name").fill("Pooled five-day");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.locator("#route-pooled").click();
  await expect(page.locator("#feasible-units")).toHaveText("0 served");
  await expect(page.locator("#requested-state")).toHaveText("Blocked");
  await expect(page.locator("#result-note")).toContainText("5-day promise misses");

  await page.locator("#compare-button").click();
  await expect(page.locator("#compare-panel")).toBeVisible();
  await expect(page.locator('[data-row="Served units"]')).toContainText("8");
  await expect(page.locator('[data-row="Served units"]')).toContainText("0");
  await expect(page.locator("#compare-warning")).toHaveCount(0);

  // Freezing stores both revisions and the verdict; a later edit cannot rewrite it.
  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#decision-run")).toContainText("Frozen run");
  // The local runner recomputed the pair from the stored snapshots.
  await expect(page.locator("#decision-run")).toContainText("verified by local replay");
  const frozenText = (await page.locator("#decision-run").textContent()) ?? "";
  const runId = /run_[a-z0-9]+/.exec(frozenText)?.[0];
  expect(runId).toBeTruthy();
  // The run is listed with its revision pair, its replay status and the served
  // counts it recorded. Replaying it re-checks the same record in place.
  await expect(page.locator(`[data-run="${runId}"]`)).toBeVisible();
  await expect(page.locator(`[data-run="${runId}"]`)).toContainText("verified");
  await expect(page.locator(`[data-run="${runId}"]`)).toContainText("8 vs 0 served");
  await page.locator(`#replay-${runId}`).click();
  await expect(page.locator(`[data-run="${runId}"]`)).toContainText("verified");
  await expect(page.locator(`[data-run="${runId}"]`)).toContainText("1 → 1");
  // The recorded comparison and the sweep limits travel with the run, so the
  // screen and the frozen evidence cannot report different coverage.
  await page.locator(`[data-run="${runId}"] summary`).click();
  await expect(page.locator(`[data-run="${runId}"]`)).toContainText("Served units: 8 vs 0");
  await expect(page.locator(`[data-run="${runId}"]`)).toContainText(/preferred|tie/);

  // A second Freeze of the same display is a retry: the same key returns the
  // recorded run instead of writing another one.
  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#decision-run")).toContainText(runId!);
  await page.getByRole("button", { name: "Close" }).click();

  // The selected child survives a reload; the baseline remains one select away.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#feasible-units")).toHaveText("0 served");

  const baseline = await page.locator("#branch-select option").first().getAttribute("value");
  if (!baseline) throw new Error("no baseline option");
  await page.selectOption("#branch-select", baseline);
  await expect(page.locator("#feasible-units")).toHaveText("8 served");
  await expect(page.locator(".branchbar")).toContainText("baseline");

  // The frozen run is still the same record after the branch moved on.
  const runs = await page.evaluate(async () => {
    const state = await (await fetch("/api/state")).json();
    const response = await fetch(`/api/blueprints/${state.blueprint.id}/decision-runs`);
    return (await response.json()).items;
  });
  expect(runs.map((item: { id: string }) => item.id)).toContain(runId);
  expect(runs).toHaveLength(1);
  expect(runs[0].output.comparable).toBe(true);
  expect(
    runs[0].output.rows.find((row: { label: string }) => row.label === "Served units").right,
  ).toBe("0");
  expect(runs[0].output.engaged_revisions ?? runs[0].baseline_rev).toBe(1);
  expect(runs[0].verification_status).toBe("verified");
  expect(runs[0].verification.replay_digest).toBe(runs[0].verification.output_digest);

  // Schema 5: the run keeps the inputs it was evaluated on, so one later save
  // cannot destroy what the run published.
  expect(runs[0].baseline_snapshot).not.toBeNull();
  expect(runs[0].candidate_snapshot).not.toBeNull();
  expect(runs[0].candidate_snapshot.nodes.length).toBeGreaterThan(0);
  expect(runs[0].contract).toMatchObject({ metric: "weekly_contribution_delta", comparable: true });
  expect(runs[0].case_set).toEqual([10]);
  expect(runs[0].evidence_manifest.length).toBeGreaterThan(0);
  expect(typeof runs[0].evidence_manifest[0].review).toBe("string");
  expect(String(runs[0].input_fingerprint)).toHaveLength(64);
  expect(runs[0].policy_version).toBe("axiom-run-policy/4");
});

/**
 * Handbook 6.5 line 372: "Add an integer sweep for one uncertain input to locate
 * crossings and batch jumps." Three sampled volumes say whether a reversal is
 * possible; the sweep says where it happens.
 */
test("the comparison sweeps the volume and states the preference and coverage", async ({ page }) => {
  await openSeed(page);
  // Compare reads a branch against its parent, so fork first and then change the
  // child: a 6-minute step against the baseline's 12. An identical pair is a tie
  // band, and the sweep must say "tie" rather than invent a preferred option.
  await page.locator("#fork-name").fill("Faster print");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#field-active-minutes").fill("6");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator("#compare-button").click();
  await expect(page.locator("#compare-panel, .drawer").first()).toBeVisible();
  await expect(page.locator("#sweep-block")).toBeVisible();
  await expect(page.locator("#sweep-summary")).toContainText(
    /preferred wherever|preferred option changes|tie at every comparable/,
  );
  await expect(page.locator("#sweep-coverage")).toContainText("comparable");
  const rows = page.locator("#sweep-table tbody tr");
  expect(await rows.count()).toBeGreaterThan(0);
  // The table shows the ends and every change of preference, not 21 identical rows.
  await expect(page.locator("#sweep-table tbody tr").first()).toBeVisible();
});
