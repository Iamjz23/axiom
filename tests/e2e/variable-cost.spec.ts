import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook M1.1, normal entry point: "Exercise UI -> save -> reload -> fork ->
 * freeze -> export. Known 25-cent fee at 6 units lowers the existing 7200 cents
 * to 7050. Explicit zero gives 7200, explicitly unknown suppresses contribution
 * and break-even, and all three retain six served units."
 *
 * The reference case is the six-order shop: CAD 72 of contribution before any
 * per-unit charge, six units served whatever the charge basis says.
 */
test("a per-unit cost keeps its intent through save, reload and the export", async ({ page }) => {
  await openSeed(page);
  await expect(page.locator("#contribution")).toHaveText("CAD 72");

  const score = page.getByRole("article", { name: /Economics: Shop contribution/ });
  await score.click();
  await expect(page.locator("#field-variable-basis")).toHaveValue("excluded");

  // Explicitly unknown: the money is withheld, the throughput is not.
  await page.locator("#field-variable-basis").selectOption("unknown");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#contribution")).toHaveText("unknown");
  await expect(page.locator("#feasible-units")).toHaveText("6 served");

  // The export names the missing charge instead of printing a number.
  await page.locator("#open-export").click();
  await page.locator("#doc-pilot").click();
  await expect(page.locator("#export-preview")).toContainText("per-unit charge is unknown");
  await page.keyboard.press("Escape");
  await expect(page.locator("#export-panel")).toBeHidden();

  // Reload restores the same record and the same intent.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#feasible-units")).toHaveText("6 served");
  await expect(page.locator("#contribution")).toHaveText("unknown");
  await score.click();
  await expect(page.locator("#field-variable-basis")).toHaveValue("unknown");

  // A known 25 cents charges once per served unit: 7200 - 6 x 25 = 7050.
  await page.locator("#field-variable-basis").selectOption("known");
  await page.locator("#field-variable-cents").fill("0.25");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#contribution")).toHaveText("CAD 70.5");
  await expect(page.locator("#feasible-units")).toHaveText("6 served");
  await expect(score).toContainText("CAD 0.25 / order variable");

  // And the export states the charge it actually used.
  await page.locator("#open-export").click();
  await page.locator("#doc-pilot").click();
  await expect(page.locator("#export-preview")).toContainText(
    "The per-unit charge is CAD 0.25 per served order",
  );
});
