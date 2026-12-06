import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * T04–T05: a typed board, an explained rejection, a review step that consumes
 * real capacity, an actor label that changes no dollars, and a disconnected
 * process that cannot silently sell.
 */
test("the route can be rewired, and only volume carries a quantity", async ({ page }) => {
  await openSeed(page);
  await expect(page.locator("#contribution")).toHaveText("CAD 72");

  // A new process is disconnected: the result is cleared, not guessed.
  await page.locator("#add-process").click();
  await expect(page.locator("#score-error")).toContainText("No result yet");
  await expect(page.locator("#route-hint")).toContainText("Connect volume in");
  await expect(page.locator("#field-active-minutes")).toHaveValue("5");

  // Make the inserted step cheap enough to see a capacity change at ten orders.
  await page.locator("#field-active-minutes").fill("1");

  // Replace the direct demand → print wire with demand → step-1 → print.
  await page.locator("#delete-flow-demand-print").click();
  await page.selectOption("#connect-source", "demand");
  await page.selectOption("#connect-relation", "flows_to");
  await page.selectOption("#connect-target", "step-1");
  await page.locator("#connect-button").click();
  await page.selectOption("#connect-source", "step-1");
  await page.selectOption("#connect-target", "print");
  await page.locator("#connect-button").click();

  // Ten orders now ask for 130 minutes against the same 100-minute pool.
  const slider = page.locator("#orders-slider");
  await slider.focus();
  for (let step = 0; step < 4; step += 1) await slider.press("ArrowRight");
  await expect(page.locator("#requested-load")).toContainText("130 of 100 min");
  await expect(page.locator("#requested-state")).toHaveText("Blocked");
  await expect(page.locator("#feasible-units")).toHaveText("7 served");
  await expect(page.locator("#contribution")).toHaveText("CAD 78.75");

  // An actor label is not an input: changing it changes zero dollars.
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#field-actor").fill("Robot label");
  await expect(page.locator("#contribution")).toHaveText("CAD 78.75");

  // Unknown time is unknown, not zero and not a guessed feasible count. At six
  // orders the known lower bound still fits, so the unknown is what decides.
  await page.getByRole("article", { name: /Process: New step 1/ }).click();
  const active = page.locator("#field-active-minutes");
  await active.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Backspace");
  await expect(active).toHaveValue("");
  await slider.focus();
  await slider.press("Home");
  for (let step = 0; step < 6; step += 1) await slider.press("ArrowRight");
  await expect(page.locator("#requested-state")).toHaveText("Unknown");
  await expect(page.locator("#feasible-units")).toHaveText("unknown");

  // Restore the step, then return to ten orders for the gate checks.
  await page.getByRole("article", { name: /Process: New step 1/ }).click();
  await page.locator("#field-active-minutes").fill("1");
  await expect(page.locator("#feasible-units")).toHaveText("6 served");
  await slider.focus();
  for (let step = 0; step < 4; step += 1) await slider.press("ArrowRight");
  await expect(page.locator("#feasible-units")).toHaveText("7 served");

  // A failed sign-off admits nothing.
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.selectOption("#field-gate", "fail");
  await expect(page.locator("#feasible-units")).toHaveText("0 served");
  await expect(page.locator("#contribution")).toHaveText("CAD 0");
  await page.selectOption("#field-gate", "pass");
  await expect(page.locator("#feasible-units")).toHaveText("7 served");

  // A one-hop focus dims the cards that are not the selection or its neighbor.
  const scoreNode = page.locator(".react-flow__node").filter({ hasText: "Shop contribution" });
  await page.getByRole("article", { name: /Demand: Shelf-label orders/ }).click();
  await page.locator("#focus-toggle").click();
  await expect(scoreNode).toHaveClass(/is-dimmed/);
  await page.locator("#focus-toggle").click();
  await expect(scoreNode).not.toHaveClass(/is-dimmed/);

  // Evidence cannot be dragged into the volume path, and the old edge stays.
  await page.selectOption("#connect-source", "proof-evidence");
  await page.selectOption("#connect-relation", "flows_to");
  await page.selectOption("#connect-target", "score");
  await page.locator("#connect-button").click();
  await expect(page.locator("#connect-error")).toContainText("carries a claim, not volume");
  await expect(page.locator("#contribution")).toHaveText("CAD 78.75");
});

test("a reloaded branch continues numbering without duplicating a card id", async ({ page }) => {
  await openSeed(page);
  await page.locator("#add-process").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.getByRole("article", { name: /Process: New step 1/ })).toHaveCount(1);

  await page.locator("#add-process").click();
  await expect(page.getByRole("article", { name: /Process: New step 2/ })).toHaveCount(1);
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#save-state")).not.toHaveText("Save failed");
});
