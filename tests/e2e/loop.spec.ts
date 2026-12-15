import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";

/**
 * Handbook M5.2: the loop runs on one frozen baseline, keeps an undecided
 * release unresolved, can end with no acceptable redesign, and reports the same
 * result twice.
 */
test("the loop proposes, replays and decides without inventing an accepted design", async ({
  page,
}) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-ap-exception").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  // The serial AP case: four executable mechanisms apply, and each introduces an undecided gate.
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
  expect(await proposals.count()).toBe(4);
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

/**
 * Handbook M5.2 / AI-2 acceptance: "a known losing redesign is retired with a
 * reproducible counterexample". On the routed AP week, with a fee on the demand
 * card and the buyer's refusal of it on record, the ordinary loop panel retires
 * the redesign through the hard budget-refusal scenario and shows the exact input
 * and metric values; a reload reads the same counterexample back from the notebook.
 */
test("the ordinary loop retires a redesign with its exact counterexample, and a reload keeps it", async ({
  page,
}) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-ap-routed").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator("#pack-ap-routed").click();
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();
  await expect(page.locator("#run-loop")).toBeVisible();

  // Every release gate on the route is decided (a background fact for this journey).
  const saved = await page.evaluate(async () => {
    const state = await (await fetch("/api/state")).json();
    const branch = await (await fetch("/api/branches/" + state.branch.id)).json();
    const graph = branch.graph;
    for (const node of graph.nodes) {
      if (node.data.gates) {
        node.data.gates = node.data.gates.map((gate: { id: string }) => ({ ...gate, state: "pass" }));
      }
    }
    const response = await fetch("/api/branches/" + state.branch.id, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ base_rev: branch.rev, graph }),
    });
    return response.status;
  });
  expect(saved).toBe(200);
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();

  // The fee and the buyer's refusal of it are recorded in the inspector, the way a
  // reviewer would: a price on the demand card and a failed buyer gate.
  await page.getByRole("article", { name: /Demand:/ }).click();
  await page.locator("#field-price").fill("50");
  await page.locator("#gate-use-buyer_accepts_fee").click();
  await page.locator("#gate-new-state").selectOption("fail");
  await page.locator("#gate-add").click();
  await expect(page.locator('#gates-editor li[data-gate="buyer_accepts_fee"]')).toHaveAttribute(
    "data-state",
    "fail",
  );
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();

  await page.locator("#run-loop").click();
  // The assisted redesign does not apply to this route (rejected, nothing replayed);
  // the prefilled one is replayed and retired by the hard scenario.
  const retired = page
    .locator('#loop-report li[data-status="rejected"]')
    .filter({ hasText: "Budget refusal" });
  await expect(retired).toHaveCount(1);
  await expect(retired).toHaveAttribute("data-charged", "true");
  const exact = retired.locator('[data-counterexample="budget_refusal"]');
  await expect(exact).toContainText("0 released");
  await expect(exact).toContainText("9 rejected");
  await expect(exact).toContainText("1 deferred");
  // Hand arithmetic: intake 10 x 48 s = 480 s; standard 8 x 60 s = 480 s; the first
  // exception takes 396 s (876 s of 1140 s), the second would need 1272 s and is
  // deferred; the nine finished cases are rejected at the buyer's gate:
  // (480 + 876) / 60 = 22.6 minutes.
  await expect(exact).toContainText("gate buyer_accepts_fee recorded fail");
  await expect(exact).toContainText("22.6 min");
  await expect(page.locator("#loop-status")).toContainText("no acceptable redesign");
  await expect(page.locator("#loop-run-id")).not.toHaveText("not saved");

  // The notebook stores the counterexample as data: a reload reads the same one.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();
  await expect(page.locator("#loop-report")).toHaveAttribute("data-source", "persisted");
  const again = page.locator('#loop-report li[data-status="rejected"] [data-counterexample="budget_refusal"]');
  await expect(again).toHaveCount(1);
  await expect(again).toContainText("0 released");
  await expect(again).toContainText("9 rejected");
});
