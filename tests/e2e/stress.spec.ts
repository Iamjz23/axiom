import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";

/**
 * Handbook M5.1: the frozen baseline and the versioned suite produce the same
 * result twice; skipped/inapplicable rows are counted with reasons; the failure
 * cases and both controls are visible.
 */
test("the stress suite runs against the frozen routed baseline and is repeatable", async ({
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

  await page.locator("#run-stress").click();
  const statement = page.locator("#stress-statement");
  await expect(statement).toContainText("scenarios on");
  await expect(statement).toContainText("passed");
  await expect(page.locator("#stress-reviewer_absent")).toHaveAttribute("data-status", "passed");
  await expect(page.locator("#stress-delayed_approval")).toContainText("held");
  await expect(page.locator("#stress-control_normal")).toContainText("reproduces");
  await expect(page.locator("#stress-control_success")).toContainText("served");
  await expect(page.locator("#stress-missing_capacity")).toContainText("stopped safely");
  // The routed week carries no fee, so a buyer scenario has nothing to refuse: it
  // is counted as inapplicable with its reason, never reported as a pass.
  await expect(page.locator("#stress-budget_refusal")).toHaveAttribute("data-status", "inapplicable");
  await expect(page.locator("#stress-budget_refusal")).toContainText("no unit price");
  await expect(page.locator("#stress-incumbent_response")).toHaveAttribute("data-status", "inapplicable");
  const first = await statement.textContent();

  await page.locator("#run-stress").click();
  await expect(statement).toHaveText(first ?? "");
});

/**
 * Handbook AI-1: "a skeptical buyer opens a demand question unless a sourced
 * willingness-to-buy constraint exists". A priced board with no recorded buyer
 * condition is blocked pending evidence; a sourced pass recorded in the inspector
 * answers it; a recorded refusal fails the design with its exact counterexample.
 */
test("a priced board is blocked until the buyer's condition is sourced, then passes or fails on it", async ({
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
  const state = await (await page.request.get("/api/state")).json();
  const source = await page.request.post(`/api/blueprints/${state.blueprint.id}/sources`, {
    data: { title: "Signed purchase order", text: "The buyer agrees to pay the stated fee.", share_scope: "private" },
  });
  expect(source.ok()).toBeTruthy();
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();

  // A fee on the demand card, and nothing recorded about whether the buyer pays it.
  await page.getByRole("article", { name: /Demand:/ }).click();
  await page.locator("#field-price").fill("50");
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();
  await page.locator("#run-stress").click();
  const budget = page.locator("#stress-budget_refusal");
  await expect(budget).toHaveAttribute("data-status", "blocked_pending_evidence");
  await expect(budget).toContainText("Will the buyer pay 5000 cents per unit");
  await expect(page.locator("#stress-counts")).toContainText("2 blocked pending evidence");

  // A pass with no source is refused by the editor; with a source it is recorded.
  await page.getByRole("article", { name: /Demand:/ }).click();
  await page.locator("#gate-use-buyer_accepts_fee").click();
  await page.locator("#gate-new-state").selectOption("pass");
  await page.locator("#gate-add").click();
  await expect(page.locator("#gate-error-new")).toContainText("needs a source");
  await page.locator("#gate-new-source").selectOption({ label: "Signed purchase order" });
  await page.locator("#gate-add").click();
  const gate = page.locator('#gates-editor li[data-gate="buyer_accepts_fee"]');
  await expect(gate).toHaveAttribute("data-state", "pass");
  await expect(page.locator("#gate-source-buyer_accepts_fee")).toHaveValue(/.+/);
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();
  await page.locator("#run-stress").click();
  await expect(budget).toHaveAttribute("data-status", "passed");
  await expect(budget).toContainText("sourced");

  // The buyer then refuses: the same gate recorded as fail fails the design.
  await page.getByRole("article", { name: /Demand:/ }).click();
  await page.locator("#gate-state-buyer_accepts_fee").selectOption("fail");
  await expect(gate).toHaveAttribute("data-state", "fail");
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();
  await page.locator("#run-stress").click();
  await expect(budget).toHaveAttribute("data-status", "failed");
  await expect(budget.locator('[data-counterexample="budget_refusal"]')).toContainText("0 released");
  await expect(page.locator("#stress-counts")).toContainText("1 failed");

  // Each edit is one undo step: the refusal, then the gate itself.
  await page.getByRole("article", { name: /Demand:/ }).click();
  await page.locator("#undo-edit").click();
  // An undo closes the inspector; reopen the card to read the restored gate.
  await page.getByRole("article", { name: /Demand:/ }).click();
  await expect(page.locator("#gate-state-buyer_accepts_fee")).toHaveValue("pass");
  await page.locator("#undo-edit").click();
  await page.getByRole("article", { name: /Demand:/ }).click();
  await expect(page.locator("#gates-editor")).toBeVisible();
  await expect(page.locator("#gate-state-buyer_accepts_fee")).toHaveCount(0);
});
