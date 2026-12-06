import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * T08: a fork is a child at the captured revision. A five-day pooled promise
 * fails a three-day deadline, and the baseline is still one select away.
 */
test("a fork can test a five-day pool against a three-day buyer deadline", async ({ page }) => {
  await openSeed(page);

  const slider = page.locator("#orders-slider");
  await slider.focus();
  for (let step = 0; step < 4; step += 1) await slider.press("ArrowRight");
  await expect(page.locator("#feasible-units")).toHaveText("8 served");

  // This buyer cannot wait more than three days.
  await page.getByRole("article", { name: /Demand: Shelf-label orders/ }).click();
  await page.locator("#field-buyer-max-days").fill("3");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.locator("#fork-name").fill("Pooled five-day");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.locator("#route-pooled").click();
  await expect(page.locator("#feasible-units")).toHaveText("0 served");
  await expect(page.locator("#requested-state")).toHaveText("Blocked");
  await expect(page.locator("#result-note")).toContainText("5-day promise misses");

  await page.locator("#compare-button").click();
  await expect(page.locator("#compare-panel")).toBeVisible();
  await expect(page.locator('[data-row="Served units"]')).toContainText("8");
  await expect(page.locator('[data-row="Served units"]')).toContainText("0");
  await expect(page.locator("#compare-warning")).toHaveCount(0);
  await page.getByRole("button", { name: "Close" }).click();

  // The selected child survives a reload; the baseline remains one select away.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#feasible-units")).toHaveText("0 served");

  const baseline = await page.locator("#branch-select option").first().getAttribute("value");
  if (!baseline) throw new Error("no baseline option");
  await page.selectOption("#branch-select", baseline);
  await expect(page.locator("#feasible-units")).toHaveText("8 served");
  await expect(page.locator(".branchbar")).toContainText("baseline");
});
