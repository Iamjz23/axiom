import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";

/**
 * Handbook M1.4 / F06: pasted project notes were created shareable through the
 * library while the Sources drawer defaulted to private. The same paste through
 * two ordinary paths must reach the same scope, and it must be shown before save.
 */
test("a pasted company note starts private through the library", async ({ page }) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (await page.locator("#open-library").count()) {
    await page.locator("#open-library").click();
  }
  await page.locator("#route-role").click();
  await expect(page.locator("#source-route")).toBeVisible();
  // The scope is stated before the save, not decided afterwards.
  await expect(page.locator("#custom-source-scope")).toHaveValue("private");
  await expect(page.locator("#source-scope-hint")).toContainText("Private is the default");

  await page.locator("#custom-word").fill("Vendor invoice exception");
  await page.locator("#custom-source-title").fill("Synthetic vendor note");
  await page
    .locator("#custom-source-text")
    .fill("Synthetic record: nine of ten invoices cleared before the cutoff.");
  await page.locator("#start-custom").click();
  await expect(page.locator("#open-sources")).toBeVisible();

  await page.locator("#open-sources").click();
  const sources = page.getByRole("dialog", { name: "Sources" });
  await expect(sources).toBeVisible();
  const row = sources.locator("#source-list li").first();
  await expect(row).toContainText("Synthetic vendor note");
  await expect(row).toContainText("private");
  await expect(row).not.toContainText("shareable");
});
