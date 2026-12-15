import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook section 3, "Workbench": the selected object gets a "Trace one case"
 * view that reads in work order, with the accountable handoff and the evidence
 * below it — and section 6.1 step 6: what remains unverified is named, not
 * smoothed over.
 */
test("a selected card traces the case in work order", async ({ page }) => {
  await openSeed(page);

  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await expect(page.getByTestId("inspector-body")).toBeVisible();
  await page.locator("#trace-selected").click();
  await expect(page.locator("#trace-panel")).toBeVisible();

  // The request bookends the route.
  await expect(page.locator("#trace-request")).toContainText("Shelf-label orders");
  await expect(page.locator("#trace-request")).toContainText("6 orders");
  await expect(page.locator("#trace-request")).toContainText("Retail buyer");
  await expect(page.locator("#trace-request")).toContainText("price recorded");
  await expect(page.locator("#trace-focus")).toContainText("Print labels");

  // One step, read as work: owner, artifact in and out, and the pool it draws on.
  await expect(page.locator("#trace-steps > li")).toHaveCount(1);
  const step = page.locator("#trace-step-print");
  await expect(step).toHaveAttribute("data-focus", "true");
  await expect(step).toContainText("Print labels");
  await expect(step).toContainText("Shop operator");
  await expect(page.locator("#trace-artifacts-print")).toContainText(
    "Approved artwork → Printed labels",
  );
  await expect(step).toContainText("spare minutes this week");

  // The gate passes, but no person is named to say yes — and the trace says so.
  await expect(page.locator("#trace-gates-print li")).toContainText("Gate passes in model");
  await expect(page.locator("#trace-gates-print li")).toContainText("nobody named");
  await expect(page.locator("#trace-evidence-print li")).toContainText(
    "Buyer approval is required before printing.",
  );
  await expect(page.locator("#trace-evidence-print li")).toHaveAttribute("data-review", "assumed");

  await expect(page.locator("#trace-release")).toContainText("Release authority not recorded");
  await expect(page.locator("#trace-release")).not.toContainText("Shop operator");
  await expect(page.locator("#trace-outcome")).toContainText("Shop contribution");
  const unverified = page.locator("#trace-unverified");
  await expect(unverified).toContainText("no named releaser for proof_approved");
  await expect(unverified).toContainText("evidence: Proof approval is assumed");

  // Escape closes the drawer and gives focus back to the control that opened it.
  await page.keyboard.press("Escape");
  await expect(page.locator("#trace-panel")).toBeHidden();
  await expect(page.locator("#trace-selected")).toBeFocused();
});

test("the branch bar opens the trace without a selected card", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-trace").click();
  await expect(page.locator("#trace-panel")).toBeVisible();
  await expect(page.locator("#trace-focus")).toHaveCount(0);
  await expect(page.locator("#trace-step-print")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#trace-panel")).toBeHidden();
});

test("a held step is reported as held, not as released", async ({ page }) => {
  await openSeed(page);
  // Turn the shelf gate into an unknown approval: the route can no longer claim
  // it was released by anyone.
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#field-gate").selectOption("unknown");
  await page.locator("#open-trace").click();
  const gate = page.locator("#trace-gates-print li");
  await expect(gate).toHaveAttribute("data-state", "unknown");
  await expect(gate).toContainText("Gate state unknown");
  await expect(gate).not.toContainText("Released");
  await expect(page.locator("#trace-step-print")).toHaveAttribute("data-held", "true");
  await expect(page.locator("#trace-unverified")).toContainText("proof_approved approval");
});
