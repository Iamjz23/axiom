import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook section 3, "Accessibility and recovery acceptance": "Run the full
 * journey with keyboard only at 1366x768 and 900 px width... Add one new journey
 * for a noncommercial case with unknown price and a required hold."
 *
 * The case is internal (no selling price), and the release hold is a gate the
 * operator has not decided. Nothing may invent a number or a release.
 */
test("a noncommercial case with an unknown price and a required hold releases nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();

  // Keyboard only to reach the case: tab until the control is focused.
  const tabTo = async (id: string, limit = 150) => {
    for (let press = 0; press < limit; press += 1) {
      await page.keyboard.press("Tab");
      if (await page.evaluate((wanted) => document.activeElement?.id === wanted, id)) return true;
    }
    return false;
  };

  // A running project hides the start gate behind the Cases button.
  if (!(await page.locator("#pack-ap-exception").count())) {
    expect(await tabTo("open-library"), "the catalog opens by keyboard").toBe(true);
    await page.keyboard.press("Enter");
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  expect(await tabTo("pack-ap-exception"), "a case is reachable by keyboard").toBe(true);
  await page.keyboard.press("Enter");
  await expect(page.locator("#feasible-units")).toHaveText("15 served");

  // The case has no selling price at all.
  await expect(page.locator("#contribution")).toHaveText("unknown");

  // Under the release capacity the route fits; move to it by keyboard.
  await page.locator("#orders-slider").focus();
  for (let press = 0; press < 8; press += 1) await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#requested-load")).toContainText("12 exceptions");
  await expect(page.locator("#feasible-units")).toHaveText("12 served");
  await expect(page.locator("#requested-state")).toHaveText("Fits");

  // Hold the release: the accountable gate is undecided, not passed.
  await page.getByRole("article", { name: /Process: Release exception/ }).click();
  await page.locator("#field-gate").selectOption("unknown");
  await expect(page.locator("#requested-state")).toHaveText("Unknown");
  await expect(page.locator("#feasible-units")).toHaveText("unknown");
  await expect(page.locator("#result-note")).toContainText("unknown");
  await expect(page.locator("#contribution")).toHaveText("unknown");

  // The trace names the hold instead of claiming a release.
  await page.locator("#open-trace").click();
  await expect(page.locator("#trace-panel")).toBeVisible();
  // Instantiated card ids carry the pack prefix.
  const hold = page.locator('#trace-gates-ap-release li[data-state="unknown"]');
  await expect(hold).toHaveCount(1);
  await expect(hold).toHaveAttribute("data-gate", "proof_approved");
  await expect(hold).toHaveAttribute("data-state", "unknown");
  await expect(hold).toContainText("Gate state unknown. Reviewer:");
  await expect(hold.locator("strong")).toHaveText("nobody named");
  await expect(page.locator("#trace-step-ap-release")).toHaveAttribute("data-held", "true");
  await expect(page.locator("#trace-release strong")).toHaveText("Release authority not recorded");
  // The hold, the missing releaser and the unknown price are all named.
  await expect(page.locator("#trace-unverified")).toContainText("proof_approved approval");
  await expect(page.locator("#trace-unverified")).toContainText("no named releaser");
  await expect(page.locator("#trace-unverified")).toContainText("selling price");

  // Escape returns focus, and the same hold survives at 900 px.
  await page.keyboard.press("Escape");
  await expect(page.locator("#trace-panel")).toBeHidden();
  await expect(page.locator("#open-trace")).toBeFocused();
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(page.locator("#requested-state")).toHaveText("Unknown");
  await expect(page.locator("#feasible-units")).toHaveText("unknown");
  await expect(page.locator("#contribution")).toHaveText("unknown");
  await page.locator("#open-export").click();
  const preview = page.locator("#export-preview");
  await expect(preview).toContainText("unknown");
  await expect(preview).not.toContainText("CAD 0");
});

/**
 * Handbook section 3, "Status announcements": the precise volume control and the
 * save chip report their own state, not only the range slider.
 */
test("the precise volume field and the save chip announce their state", async ({ page }) => {
  await openSeed(page);
  const announce = page.locator("#result-announcement");
  await expect(announce).toHaveText("");

  await page.locator("#orders-input").fill("12");
  await page.keyboard.press("Enter");
  await expect(announce).toContainText("12 requested");

  // The save chip is a polite live region, so a save is not silent.
  await expect(page.locator("#save-state")).toHaveAttribute("role", "status");
  await expect(page.locator("#save-state")).toHaveAttribute("aria-live", "polite");
  await expect(page.locator("#save-state")).toHaveText("Saved");
});
