import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * W2a: a board with a split freezes under routed-week/1 and the local replay
 * verifies it, exactly as a serial board does. The server resolves the contract
 * and the case set from the saved board, and a replay after the fact still agrees.
 *
 * Written alongside the change and not yet run in the gate: the orchestrator runs
 * the browser journeys.
 */
test("a routed board freezes, verifies and replays under routed-week/1", async ({ page }) => {
  await openSeed(page);
  await page.locator("#fork-name").fill("With a split");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#add-decision").click();
  await expect(page.locator("#feasible-units")).toHaveText("6 released");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.locator("#compare-button").click();
  await expect(page.locator("#compare-panel")).toBeVisible();
  // The table is the routed one: released cases against the old route, same solver.
  await expect(page.locator('[data-row="Released cases"]')).toBeVisible();
  await expect(page.locator("#sensitivity-table")).toHaveCount(0);

  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#decision-run")).toContainText("Frozen run");
  await expect(page.locator("#decision-run")).toContainText("verified by local replay");
  const frozenText = (await page.locator("#decision-run").textContent()) ?? "";
  const runId = /run_[a-z0-9]+/.exec(frozenText)?.[0];
  expect(runId).toBeTruthy();
  await expect(page.locator(`[data-run="${runId}"]`)).toContainText("released");

  await page.locator(`#replay-${runId}`).click();
  await expect(page.locator(`[data-run="${runId}"]`)).toContainText("verified");

  const runs = await page.evaluate(async () => {
    const state = await (await fetch("/api/state")).json();
    const response = await fetch(`/api/blueprints/${state.blueprint.id}/decision-runs`);
    return (await response.json()).items;
  });
  expect(runs).toHaveLength(1);
  expect(runs[0].engine_version).toBe("routed-week/1");
  expect(runs[0].verification_status).toBe("verified");
  expect(runs[0].verification.replay_digest).toBe(runs[0].verification.output_digest);
  expect(runs[0].verification.contract_resolution).toBe("server");
  expect(runs[0].case_set).toHaveLength(3);
  // The recorded output carries the evidence the digest covers.
  expect(runs[0].output.ledgers.candidate.ledger.arrived).toBeGreaterThan(0);
  expect(runs[0].output.eligibility.candidate_kind).toBe("routed");
  expect(Array.isArray(runs[0].output.diagnostics.candidate)).toBe(true);
});
