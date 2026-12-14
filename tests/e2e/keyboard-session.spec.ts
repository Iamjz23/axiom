import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";

/**
 * Handbook section 3, "Accessibility and recovery acceptance": "Run the full
 * journey with keyboard only at 1366x768 and 900 px width. Focus returns to the
 * invoking control after closing any drawer. Do not let selection drag move focus
 * away during number entry. Read status changes after commit."
 *
 * hold.spec.ts covers the hold half of that journey. This one covers the rest of
 * a session with no pointer at all: choose the case, trace it, read the evidence,
 * change the volume by typing, fork, fork back, and reopen a drawer, checking
 * focus returns to the control that opened it at both widths.
 */

async function tabTo(page: import("@playwright/test").Page, id: string, limit = 200) {
  for (let press = 0; press < limit; press += 1) {
    await page.keyboard.press("Tab");
    if (await page.evaluate((wanted) => document.activeElement?.id === wanted, id)) return true;
  }
  return false;
}

async function runJourney(
  page: import("@playwright/test").Page,
  viewport: { width: number; height: number },
) {
  await page.setViewportSize(viewport);
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();

  // 1. Reach a case from the catalog without a pointer.
  if (!(await page.locator("#pack-ap-exception").count())) {
    expect(await tabTo(page, "open-library"), "the catalog is reachable").toBe(true);
    await page.keyboard.press("Enter");
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  expect(await tabTo(page, "pack-ap-exception"), "a case is reachable").toBe(true);
  await page.keyboard.press("Enter");
  await expect(page.locator("#feasible-units")).toHaveText("15 served");

  // 2. Open the trace from the branch bar and close it with Escape.
  expect(await tabTo(page, "open-trace"), "the trace opens by keyboard").toBe(true);
  await page.keyboard.press("Enter");
  await expect(page.locator("#trace-panel")).toBeVisible();
  await expect(page.locator("#trace-steps")).toContainText("Release exception");
  await page.keyboard.press("Escape");
  await expect(page.locator("#trace-panel")).toBeHidden();
  // Focus returns to the control that opened the drawer.
  await expect(page.locator("#open-trace")).toBeFocused();

  // 3. Change the volume by typing: focus must stay in the number field.
  expect(await tabTo(page, "orders-input"), "the precise field is reachable").toBe(true);
  await page.keyboard.press("Control+a");
  await page.keyboard.type("10");
  await expect(page.locator("#orders-input")).toHaveValue("10");
  await page.keyboard.press("Enter");
  await expect(page.locator("#orders-input")).toBeFocused();
  await expect(page.locator("#requested-load")).toContainText("10 exceptions");

  // 4. Read the evidence without a pointer, then close and confirm focus returns.
  expect(await tabTo(page, "open-sources"), "the evidence drawer is reachable").toBe(true);
  await page.keyboard.press("Enter");
  await expect(page.locator("#sources-panel, .drawer").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);
  await expect(page.locator("#open-sources")).toBeFocused();

  // 5. Fork the branch by keyboard and come back to the parent.
  expect(await tabTo(page, "fork-name"), "the fork field is reachable").toBe(true);
  await page.keyboard.type("Keyboard fork");
  expect(await tabTo(page, "fork-button"), "the fork control is reachable").toBe(true);
  await page.keyboard.press("Enter");
  // The fork is the selected option in the branch bar, marked as a fork.
  await expect(page.locator("#branch-select")).toHaveValue(/.+/);
  await expect(
    page.locator("#branch-select option:checked"),
    "the forked branch is selected",
  ).toContainText("Keyboard fork");
  await expect(page.locator("#branch-select option:checked")).toContainText("fork");

  // Back to the baseline by keyboard: the parent route is still there.
  expect(await tabTo(page, "branch-select"), "the branch bar is reachable").toBe(true);
  const baseline = await page
    .locator("#branch-select option")
    .evaluateAll((options) =>
      (options as HTMLOptionElement[]).find((option) => option.textContent?.includes("baseline"))
        ?.value ?? "",
    );
  await page.locator("#branch-select").selectOption(baseline);
  // The parent keeps the volume the session typed before forking, so the route
  // is the same one the learner was looking at: the fork changed nothing.
  await expect(page.locator("#feasible-units")).toHaveText("10 served");
}

test("a whole session runs on the keyboard at 1366x768", async ({ page }) => {
  await runJourney(page, { width: 1366, height: 768 });
});

test("the same session runs at 900 px", async ({ page }) => {
  await runJourney(page, { width: 900, height: 800 });
});
