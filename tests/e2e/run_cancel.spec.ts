/**
 * M2 gate: "Operator can challenge, fork, cancel and reopen while still editing."
 *
 * Fork is covered by fork_branch.spec.ts, challenge by the acceptance suite
 * (test_m2_4). This covers cancel and reopen, which had no UI affordance at all:
 * the client had cancelRun() and nothing called it, so a run could be started from
 * the interface and never stopped from it.
 */
import { test, expect } from "./fixtures";

type Run = { run_id: string; state: string; stop_reason: string | null };
type Snapshot = {
  seq: number;
  branches: Array<{
    branch: { branch_id: string; name: string };
    nodes: Array<{ node_id: string; title: string }>;
  }>;
  runs: Run[];
};

async function snap(page: import("@playwright/test").Page, id: string): Promise<Snapshot> {
  const r = await page.request.get(`/v1/notebooks/${id}/snapshot`);
  return (await r.json()) as Snapshot;
}

test("a run can be cancelled from the interface, and reopening keeps it cancelled", async ({ page, alice }) => {
  await page.goto("/");
  await page.locator("#topic-input").fill(`Cancel check ${Date.now()}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  // Start the run and cancel it from the UI. The button only exists while a run is
  // in flight, which is the property that makes it useful rather than decorative.
  await page.getByRole("button", { name: "Draft the starting outline" }).click();
  const cancel = page.getByRole("button", { name: "Cancel the run" });
  await expect(cancel).toBeVisible({ timeout: 20_000 });
  await cancel.click();

  // The server must reach a terminal state, and it must not be 'completed'.
  await expect
    .poll(async () => {
      const snapshot = await snap(page, id);
      const run = snapshot.runs[0];
      return run ? run.state : "none";
    }, { timeout: 30_000 })
    .not.toBe("running");

  const cancelled = await snap(page, id);
  const run = cancelled.runs[0]!;
  // Report the state so a trivially-fast run cannot masquerade as a successful
  // cancellation: if this is 'completed', the cancel lost the race and the
  // assertion below would be meaningless.
  expect(
    run.state,
    `the run reached ${run.state} (stop_reason=${run.stop_reason}); ` +
      "if this is 'completed' the cancel did not take effect",
  ).toBe("cancelled");

  // Reopen: the terminal state survives a reload. A cancelled run that looks
  // completed after a refresh would quietly misreport what happened.
  const stateBefore = run.state;
  const seqBefore = cancelled.seq;
  await page.reload();
  await expect(page.locator(".workspace-bar")).toBeVisible({ timeout: 30_000 });
  const reopened = await snap(page, id);
  expect(reopened.runs[0]!.state).toBe(stateBefore);
  // No further writes were applied after cancellation.
  expect(reopened.seq).toBe(seqBefore);

  // And the notebook is still usable: cancellation must not lock the workspace.
  expect(reopened.branches[0]!.branch.branch_id).toBeTruthy();
});
