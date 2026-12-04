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

test("a run can be cancelled from the interface, and reopening keeps the terminal state", async ({ page, alice }) => {
  await page.goto("/");
  await page.locator("#topic-input").fill(`Cancel check ${Date.now()}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  // The Cancel control must exist while a run is in flight: that is what makes it
  // useful rather than decorative, and it is asserted unconditionally.
  await page.getByRole("button", { name: "Draft the starting outline" }).click();
  const cancel = page.getByRole("button", { name: "Cancel the run" });
  await expect(cancel).toBeVisible({ timeout: 20_000 });
  await cancel.click();

  // Clicking Cancel must never surface an error, whether or not the run had already
  // finished — a race the replay provider's ~1s run makes genuinely unpredictable.
  await expect(page.locator(".banner.danger")).toHaveCount(0);

  // The run must settle, and must never stay running.
  // Wait for a TERMINAL state, not merely "not running": `queued` is also not
  // "running", so polling for the negation returned while the worker had not yet
  // picked the run up, and the assertion below then failed on a healthy queue.
  // The run is only interesting once it has settled.
  await expect
    .poll(async () => {
      const snapshot = await snap(page, id);
      const run = snapshot.runs[0];
      return run ? run.state : "none";
    }, { timeout: 30_000 })
    .toMatch(/^(cancelled|completed|failed)$/);

  const first = await snap(page, id);
  const run = first.runs[0]!;
  // Which of cancelled/completed wins is not controllable from a browser, so this
  // asserts the reachable set and then the invariants that must hold either way.
  // The deterministic proof that a cancellation is honoured (and that a late worker
  // write is refused) is test_m2_5::test_cancel_is_fenced_and_a_late_worker_write_is_refused.
  expect(["cancelled", "completed", "failed"]).toContain(run.state);
  if (run.state === "cancelled") {
    expect(run.stop_reason, "a cancelled run must say why it stopped").toBeTruthy();
  }

  const stateBefore = run.state;
  const seqBefore = first.seq;

  // Reopen: the terminal state survives, so cancellation cannot read as success
  // after a refresh, nor the reverse.
  await page.reload();
  await expect(page.locator(".workspace-bar")).toBeVisible({ timeout: 30_000 });
  const reopened = await snap(page, id);
  expect(reopened.runs[0]!.state).toBe(stateBefore);

  // If the cancel won, nothing was written after it.
  if (stateBefore === "cancelled") {
    expect(reopened.seq).toBe(seqBefore);
  }

  // And the notebook is still usable either way: this must not lock the workspace.
  expect(reopened.branches[0]!.branch.branch_id).toBeTruthy();
});
