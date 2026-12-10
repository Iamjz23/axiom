import { expect, test, type Page } from "@playwright/test";
import { openSeed } from "./open";

/**
 * W4a.1: one active-panel descriptor. Opening a second panel replaces the first,
 * Escape closes the panel and returns focus to the control that opened it, and
 * the focus trap holds while a panel is open. The selectors are the frozen
 * contract: the top-bar open buttons, `.drawer`, `.drawer-backdrop`.
 */

const inDrawer = (page: Page) =>
  page.evaluate(() => Boolean(document.activeElement?.closest(".drawer")));

test("opening panel B closes panel A, and there is never more than one drawer", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-actions").click();
  await expect(page.locator("#template-panel")).toBeVisible();
  await expect(page.locator(".drawer")).toHaveCount(1);

  // The Templates panel opens the drill from inside itself.
  await page.locator("#template-drill").click();
  await expect(page.locator("#drill-panel")).toBeVisible();
  await expect(page.locator("#template-panel")).toHaveCount(0);
  await expect(page.locator(".drawer")).toHaveCount(1);
  await expect(page.locator(".drawer-backdrop")).toHaveCount(1);

  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);
  await expect(page.locator(".drawer-backdrop")).toHaveCount(0);
});

test("the battle card replaces the templates panel with the export preview", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-actions").click();
  await expect(page.locator("#template-panel")).toBeVisible();
  await page.locator("#template-battle").click();
  await expect(page.locator("#export-preview")).toBeVisible();
  await expect(page.locator("#template-panel")).toHaveCount(0);
  await expect(page.locator(".drawer")).toHaveCount(1);
});

for (const [opener, panel] of [
  ["#open-export", "#export-panel"],
  ["#open-sources", `.drawer[aria-label="Sources"]`],
  ["#open-trace", "#trace-panel"],
  ["#open-drill", "#drill-panel"],
  ["#compare-button", "#compare-panel"],
] as const) {
  test(`Escape closes ${panel} and returns focus to ${opener}`, async ({ page }) => {
    await openSeed(page);
    await page.locator(opener).click();
    await expect(page.locator(panel)).toBeVisible();
    // Focus moves into the panel on open.
    await expect.poll(() => inDrawer(page)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(page.locator(".drawer")).toHaveCount(0);
    await expect(page.locator(opener)).toBeFocused();
  });
}

test("clicking the backdrop closes the panel and returns focus to the opener", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-fieldlog").click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.locator(".drawer-backdrop").click({ position: { x: 4, y: 4 } });
  await expect(page.locator(".drawer")).toHaveCount(0);
  await expect(page.locator("#open-fieldlog")).toBeFocused();
});

test("the focus trap holds forwards and backwards while a panel is open", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-fieldlog").click();
  await expect(page.locator(".drawer")).toBeVisible();
  await expect.poll(() => inDrawer(page)).toBe(true);
  for (let press = 0; press < 40; press += 1) {
    await page.keyboard.press("Tab");
    expect(await inDrawer(page)).toBe(true);
  }
  for (let press = 0; press < 40; press += 1) {
    await page.keyboard.press("Shift+Tab");
    expect(await inDrawer(page)).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(page.locator("#open-fieldlog")).toBeFocused();
});
