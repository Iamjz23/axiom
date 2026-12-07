import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * T01–T03: one origin, the reference economics, and the first practice loop.
 * The numbers here are the handbook's worked rows, not a screenshot's opinion.
 */
test("the first practice loop: six to ten, both routes, predict, print", async ({ page }) => {
  await openSeed(page);

  // T01: the page and the version come from the same origin.
  await expect(page.locator("#health-version")).toContainText("fixture");
  await expect(page.locator("#health-version")).toContainText("v4.0.0");

  // T02: six individual orders.
  await expect(page.locator("#requested-state")).toHaveText("Fits");
  await expect(page.locator("#feasible-units")).toHaveText("6 served");
  await expect(page.locator("#contribution")).toHaveText("CAD 72");

  // T03: ten orders. The individual route asks for 120 of 100 minutes.
  const slider = page.locator("#orders-slider");
  await slider.focus();
  for (let step = 0; step < 4; step += 1) await slider.press("ArrowRight");
  await expect(page.locator("#requested-load")).toContainText("120 of 100 min");
  await expect(page.locator("#requested-state")).toHaveText("Blocked");
  await expect(page.locator("#feasible-units")).toHaveText("8 served");
  await expect(page.locator("#contribution")).toHaveText("CAD 96");

  // The pooled route serves all ten in 96 minutes.
  await page.locator("#route-pooled").click();
  await expect(page.locator("#requested-state")).toHaveText("Fits");
  await expect(page.locator("#feasible-units")).toHaveText("10 served");
  await expect(page.locator("#contribution")).toHaveText("CAD 126");

  // Prediction first, reveal second: the score is masked until an answer, and
  // the question is frozen on this case's own ten-order request.
  await page.locator("#route-individual").click();
  await page.locator("#predict-button").click();
  await expect(page.locator("#requested-load")).toHaveText("•••");
  await expect(page.locator("#feasible-units")).toHaveText("•••");
  await expect(page.locator("#predict-question")).toContainText("At 10 orders");
  await page.locator("#predict-short").click();
  await expect(page.locator("#predict-result")).toContainText("Correct");
  await expect(page.locator("#predict-result")).toContainText("Only 8 of 10 orders fit");
  await expect(page.locator("#feasible-units")).toHaveText("8 served");

  // The inspector reads from the selected card, not from the score.
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await expect(page.getByTestId("inspector-body")).toContainText("Physical Cap");
  await expect(page.locator("#field-tag")).toHaveValue("Physical Cap");
  await expect(page.locator("#field-active-minutes")).toHaveValue("12");

  // T03 print proof: the app chrome disappears and the card keeps the numbers.
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".app-shell")).toBeHidden();
  const sheet = page.locator("#print-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("What I found");
  await expect(sheet).toContainText("8 served");
  await expect(sheet).toContainText("CAD 96");
  await expect(sheet).toContainText("100 available operator minutes");
  await expect(sheet).toContainText("Three questions");
  await page.emulateMedia({ media: "screen" });
});
