import { expect, test } from "@playwright/test";

/**
 * Handbook M5.2: the loop runs on one frozen baseline, keeps an undecided
 * release unresolved, can end with no acceptable redesign, and reports the same
 * result twice.
 */
test("the loop proposes, replays and decides without inventing an accepted design", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-ap-exception").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  // The serial AP case: both presets apply, and both introduce an undecided gate.
  await page.locator("#pack-ap-exception").click();
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();

  await page.locator("#run-loop").click();
  const status = page.locator("#loop-status");
  // D-41: an undecided release gate blocks the candidate pending evidence and
  // pauses the loop; it is never retired and no design is accepted.
  await expect(status).toHaveAttribute("data-status", "paused");
  await expect(status).toContainText("blocked pending evidence");
  await expect(page.locator("#loop-report")).toHaveAttribute("data-stop-kind", "unknown_evidence");
  await expect(page.locator("#loop-replays")).toContainText("replay(s)");
  const first = await status.textContent();
  const proposals = page.locator("#loop-report li");
  expect(await proposals.count()).toBe(2);
  // The assisted candidate introduces its own protected gate undecided; it is
  // blocked pending evidence, never accepted and never retired as a failure.
  await expect(page.locator("#loop-report")).toContainText("Blocked pending evidence");
  await expect(page.locator("#loop-report")).toContainText("machine_output_checked");
  const statuses = await proposals.evaluateAll((rows) =>
    rows.map((row) => row.getAttribute("data-status")),
  );
  expect(statuses).toContain("blocked_pending_evidence");
  expect(statuses).not.toContain("accepted");

  await page.locator("#run-loop").click();
  await expect(status).toHaveText(first ?? "");
});
