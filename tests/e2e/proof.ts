import { expect, type Page } from "@playwright/test";

/** Visit the actual v4 workspace via the visible control. A reload stays in
 * the mode the operator selected; fresh tabs start in Studio. */
export async function visitProof(page: Page, url = "/") {
  await page.goto(url);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  const mode = page.locator("#mode-proof");
  if (await mode.getAttribute("aria-pressed") !== "true") await mode.press("Enter");
  await expect(mode).toHaveAttribute("aria-pressed", "true");
}
