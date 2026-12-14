import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

test("the decision order survives a keyboard reopen, independent of absolute swing", async ({ page }) => {
  await openSeed(page);
  const { blueprint } = await (await page.request.get("/api/state")).json();
  const response = await page.request.post("/api/blueprints/" + blueprint.id + "/friction-records", {
    data: {
      actor: "Service desk", case_ref: "Training example", task: "Record a handoff",
      consequence: "Pickup missed", paid_by: "Desk team", source_version: "synthetic-1",
      observed_on: "2026-12-10", observation_type: "assumed", rival: "Intake delayed",
      permitted_by: "Training fixture", cost_category: "compliance_hold",
      purchases: [
        { question: "How large?", answerer: "Owner", evidence_cost_minutes: 1,
          candidate_outcomes: [
            { outcome: "Large", changes_next_action: "Call desk", probability_bps: 7000, decision_swing_cents: 500000 },
            { outcome: "Small", changes_next_action: "Call desk", probability_bps: 3000, decision_swing_cents: 0 },
          ], next_action: "Read summary" },
        { question: "Which station?", answerer: "Dispatcher", evidence_cost_minutes: 20,
          candidate_outcomes: [
            { outcome: "Bay", changes_next_action: "Book a repair slot" },
            { outcome: "Desk", changes_next_action: "Check service intake" },
          ], next_action: "Inspect the handoff" },
      ],
    },
  });
  expect(response.status()).toBe(201);
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  const control = page.locator("#open-friction");
  await control.focus();
  await control.press("Enter");
  await expect(page.locator("#friction-authority")).toContainText("Who can authorize release");
  await expect(page.locator("#friction-rank-1")).toContainText("Which station?");
  await expect(page.locator("#friction-rank-1")).toContainText("probabilities deferred");
  await expect(page.locator("#friction-rank-2")).toContainText("How large?");
  await expect(page.locator("#friction-rank-2")).toContainText("sensitivity");
  await expect(page.locator("#friction-ranking")).not.toContainText("expected value");
});
