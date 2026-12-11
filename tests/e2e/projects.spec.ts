import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * T06: the project list opens a saved blueprint and the active project is
 * restored after a reload. Creating a new project still uses the seed control.
 */
test("a saved project can be reopened and survives reload", async ({ page }) => {
  await openSeed(page);
  await page.locator("#fork-name").fill("Child");
  await page.locator("#fork-button").click();
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  await expect(page.locator(".branchbar")).toContainText("child of baseline");

  await page.locator("#new-seed-kind").selectOption("accounting");
  await page.locator("#new-seed").click();
  await expect(page.locator(".topbar__title h1")).toContainText("Accounting");
  await expect(page.locator("#feasible-units")).toHaveText("4 served");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.locator("#open-projects").click();
  await expect(page.locator("#projects-panel")).toBeVisible();
  const shelf = page
    .locator("#project-list li")
    .filter({ hasText: "Shelf labels" })
    .getByRole("button", { name: "Open" })
    .first();
  await shelf.click();
  await expect(page.locator(".topbar__title h1")).toContainText("Shelf labels");
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator(".topbar__title h1")).toContainText("Shelf labels");
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
});
