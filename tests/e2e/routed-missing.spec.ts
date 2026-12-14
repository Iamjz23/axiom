import { visitProof } from "./proof";
import { expect, test, type Page } from "@playwright/test";

/**
 * Handbook step 7: two distinct normal-entry journeys reload and replay the new
 * graph, one with a complete routing observation and one with a missing
 * observation. Both start from the ordinary library entry (the seeded AP routed
 * case), not from a built board.
 *
 * Hand values, nineteen reviewer minutes, one clerk minute per case, the standard
 * arm one minute and the exception arm six, authority unrecorded (the exception
 * arm holds):
 *   complete observation, 8 standard + 2 exception: 8 released, 2 held.
 *   missing observation, 6 standard + 2 exception + 2 unclassified (hold):
 *   6 released, 2 held at the authority check and 2 held for the missing
 *   classification, which still spent their clerk minute.
 */
async function openApRouted(page: Page): Promise<void> {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-ap-routed").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator("#pack-ap-routed").click();
  await expect(page.locator("#feasible-units")).toHaveText("8 released");
  await expect(page.locator("#save-state")).toHaveText("Saved");
}

test("a complete routing observation reloads and replays the same result", async ({ page }) => {
  await openApRouted(page);
  await expect(page.locator("#requested-load")).toHaveText("8 standard + 2 exception");
  await expect(page.locator("#result-note")).toContainText("8 released, 2 held (authorized_release 2)");
  await expect(page.locator("#result-note")).not.toContainText("missing_classification");

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#feasible-units")).toHaveText("8 released");
  await expect(page.locator("#requested-load")).toHaveText("8 standard + 2 exception");
  await expect(page.locator("#result-note")).toContainText("8 released, 2 held (authorized_release 2)");
});

test("a missing observation is set on the split, held, saved and replayed after a reload", async ({ page }) => {
  await openApRouted(page);
  await page.getByRole("article", { name: /Split: Route by receipt match/ }).click();

  // The count has a label and a unit, and starts unrecorded (zero cases).
  const missing = page.getByLabel("Cases with no classification");
  await expect(missing).toBeVisible();
  await expect(page.locator(".mini-field", { has: missing })).toContainText("cases of the requested volume");
  await expect(missing).toHaveValue("");

  // A fractional count is refused with a reason, not rounded.
  await missing.fill("1.5");
  await expect(page.locator("#field-split-missing-cases-precision")).toContainText("whole number");
  await expect(page.locator("#feasible-units")).toHaveText("8 released");

  // The classes must still add up to the ten requested: make room, then declare two.
  await page.locator("#field-split-standard").fill("6");
  await page.locator("#field-split-standard").press("Enter");
  await missing.fill("2");
  await missing.press("Enter");
  await expect(page.locator("#field-split-missing-note")).toContainText("Declared: 10 of 10 requested.");
  await expect(page.locator("#requested-load")).toHaveText("6 standard + 2 exception + 2 unclassified");
  await expect(page.locator("#feasible-units")).toHaveText("6 released");
  await expect(page.locator("#result-note")).toContainText(
    "6 released, 4 held (authorized_release 2, missing_classification 2)",
  );
  await expect(page.getByRole("article", { name: /Split: Route by receipt match/ })).toContainText(
    "2 unclassified",
  );
  await expect(page.locator("#save-state")).toHaveText("Saved");

  // Reload: the saved value and its result are replayed from the stored graph.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#feasible-units")).toHaveText("6 released");
  await expect(page.locator("#requested-load")).toHaveText("6 standard + 2 exception + 2 unclassified");
  await expect(page.locator("#result-note")).toContainText(
    "6 released, 4 held (authorized_release 2, missing_classification 2)",
  );
  await page.getByRole("article", { name: /Split: Route by receipt match/ }).click();
  await expect(page.getByLabel("Cases with no classification")).toHaveValue("2");

  // Clearing the count puts the board back to its complete observation.
  await page.locator("#field-split-standard").fill("8");
  await page.locator("#field-split-standard").press("Enter");
  await page.getByLabel("Cases with no classification").fill("0");
  await page.getByLabel("Cases with no classification").press("Enter");
  await expect(page.locator("#feasible-units")).toHaveText("8 released");
  await expect(page.locator("#requested-load")).toHaveText("8 standard + 2 exception");
});
