import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook section 3, "Three entry points": a role, an operation and a business
 * opportunity ask for different first inputs. The catalogue follows the route,
 * so an internal service is never offered as a profit case.
 */
test("the library offers the three entry points and leads with the right cases", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-library").click();
  await expect(page.locator("#library-panel")).toBeVisible();

  await expect(page.locator("#entry-routes button")).toHaveCount(3);
  // The default is the operation route: an internal service, judged on cases.
  await expect(page.locator("#route-operation")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#route-prompt")).toContainText("delayed, rejected or reworked");
  // Both flagships are present; the internal service leads.
  await expect(page.locator('[data-pack="ap-exception"]')).toBeVisible();
  await expect(page.locator('[data-pack="retail-order"]')).toBeVisible();
  const apBox = await page.locator('[data-pack="ap-exception"]').boundingBox();
  const retailBox = await page.locator('[data-pack="retail-order"]').boundingBox();
  expect(apBox!.y).toBeLessThan(retailBox!.y);
  // The catalogue leads; a pasted source is offered underneath it.
  const operationForm = await page.locator("#source-route").boundingBox();
  const operationCards = await page.locator("#library-cards").boundingBox();
  expect(operationForm!.y).toBeGreaterThan(operationCards!.y);

  // The commercial route offers the priced cases and asks for a paying party.
  await page.locator("#route-business").click();
  await expect(page.locator("#route-prompt")).toContainText("paying party");
  await expect(page.locator('[data-pack="retail-order"]')).toBeVisible();
  const retailFirst = await page.locator('[data-pack="retail-order"]').boundingBox();
  const apAfter = await page.locator('[data-pack="ap-exception"]').boundingBox();
  expect(retailFirst!.y).toBeLessThan(apAfter!.y);
  await expect(page.locator("#route-hint")).toContainText("accountable buyer");

  // The role route starts with a source, and the form comes before the cards.
  await page.locator("#route-role").click();
  await expect(page.locator("#route-prompt")).toContainText("dated posting");
  await expect(page.locator("#source-route")).toBeVisible();
  const form = await page.locator("#source-route").boundingBox();
  const cards = await page.locator("#library-cards").boundingBox();
  expect(form!.y).toBeLessThan(cards!.y);
  // A role can be studied from any case, so nothing is hidden from the catalogue.
  await expect(page.locator('[data-pack="ap-exception"]')).toBeVisible();
  await expect(page.locator('[data-pack="retail-order"]')).toBeVisible();
  await expect(page.locator("#start-custom")).toBeDisabled();
  await page.locator("#custom-word").fill("logistics");
  await expect(page.locator("#start-custom")).toBeEnabled();
});
