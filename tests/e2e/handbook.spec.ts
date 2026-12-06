import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * T07/T09/T11: one graph read through three lenses, a four-tab drawer, a new
 * immutable source version, and low/base/high comparison.
 */
test("lenses, drawer tabs and a new source version stay on one graph", async ({ page }) => {
  await openSeed(page);

  const printCard = page.locator(".react-flow__node").filter({ hasText: "Print labels" });
  await page.locator("#lens-role").click();
  await expect(printCard.locator(".card__lens")).toContainText("Owner: Shop operator");
  await page.locator("#lens-workflow").click();
  await expect(printCard.locator(".card__lens")).toContainText("Approved artwork → Printed labels");
  await page.locator("#lens-business").click();
  await expect(printCard.locator(".card__lens")).toContainText("Physical Cap");
  await expect(page.locator(".react-flow__node")).toHaveCount(6);

  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#tab-how").click();
  await expect(page.locator("#panel-how")).toContainText("Only occupied time consumes the pool");
  await page.locator("#tab-evidence").click();
  await expect(page.locator("#panel-evidence")).toContainText("Proof approval");
  await page.locator("#tab-practice").click();
  await expect(page.locator("#panel-practice")).toContainText("Capacity");
  await page.locator("#tab-inputs").click();
  await expect(page.locator("#field-active-minutes")).toHaveValue("12");

  await page.locator("#open-sources").click();
  await page.locator("#source-title").fill("Versioned note");
  await page.locator("#source-text").fill("First version says the proof is required.");
  await page.locator("#save-source").click();
  await expect(page.locator("#source-list li")).toHaveCount(1);
  await page.locator("#new-version-source").click();
  await expect(page.locator("#versioning-note")).toContainText("new version");
  await page.locator("#source-text").fill("Second version adds the dispatch cutoff.");
  await page.locator("#save-source").click();
  await expect(page.locator("#source-list li")).toHaveCount(2);
  await expect(page.locator("#source-list")).toContainText("v2");
  await page.locator("#toggle-source-share").click();
  await expect(page.locator("#toggle-source-share")).toHaveText("Make private");
  await page.getByRole("button", { name: "Close" }).click();
});

test("comparison shows low, base and high scenarios", async ({ page }) => {
  await openSeed(page);
  const slider = page.locator("#orders-slider");
  await slider.focus();
  for (let step = 0; step < 4; step += 1) await slider.press("ArrowRight");
  await page.locator("#fork-name").fill("Sensitivity fork");
  await page.locator("#fork-button").click();
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  await page.locator("#route-pooled").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.locator("#compare-button").click();
  await expect(page.locator("#sensitivity-table")).toBeVisible();
  await expect(page.locator('[data-case="Low"]')).toContainText("8");
  await expect(page.locator('[data-case="Base"]')).toContainText("10");
  await expect(page.locator('[data-case="High"]')).toContainText("12");
  await expect(page.locator("#compare-panel")).toContainText("not probabilities");
});

test("the slider and its result are reachable by keyboard alone", async ({ page }) => {
  await openSeed(page);
  let reached = false;
  for (let step = 0; step < 40; step += 1) {
    await page.keyboard.press("Tab");
    const id = await page.evaluate(() => document.activeElement?.id ?? "");
    if (id === "orders-slider") {
      reached = true;
      break;
    }
  }
  expect(reached).toBe(true);
  await page.keyboard.press("Home");
  for (let step = 0; step < 7; step += 1) await page.keyboard.press("ArrowRight");
  await expect(page.locator("#requested-load")).toContainText("84 of 100 min");
  await expect(page.locator("#feasible-units")).toHaveText("7 served");
});
