import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook M3.3: one gesture adds a compatible split and completes both arms.
 * The graph saves as schema 2 and survives a reload. (The routed result strip is
 * M3.4; this journey proves the board and the save path.)
 */
test("a split is inserted with both arms and survives a reload", async ({ page }) => {
  await openSeed(page);
  // D-06: a schema-1 baseline keeps its historical projection; the split is an
  // explicit upgrade saved on a fork.
  await page.locator("#fork-name").fill("Split trial");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#add-decision").click();
  await expect(page.getByRole("article", { name: /Split: Route by receipt match/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /Process: Print labels/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /Process: Exception path/ })).toBeVisible();
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.getByRole("article", { name: /Split: Route by receipt match/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /Process: Print labels/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /Process: Exception path/ })).toBeVisible();
});
test("adding a split to the baseline is refused with the fork instruction", async ({ page }) => {
  await openSeed(page);
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await page.locator("#add-decision").click();
  await expect(page.getByRole("article", { name: /Split: Route by receipt match/ })).toBeVisible();
  // The draft stays editable, but it cannot be published as schema 2 in place.
  await expect(page.locator("#save-state")).toHaveText("Save failed");
  await expect(page.locator(".save-banner")).toContainText("Fork this branch");
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.getByRole("article", { name: /Split: Route by receipt match/ })).toHaveCount(0);
  const branch = await page.evaluate(async () => {
    const state = await (await fetch("/api/state")).json();
    return await (await fetch("/api/branches/" + state.branch.id)).json();
  });
  expect(branch.graph.schema_version).toBe(1);
  expect(branch.rev).toBe(0);
});
