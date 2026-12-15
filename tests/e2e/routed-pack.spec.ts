import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";

/**
 * Handbook M3.4: the AP pack ships the seeded comparison. Ten exceptions, a
 * three-minute old route, one standard and six exception minutes, nineteen
 * reviewer minutes and an undecided release authority: the strip must show the
 * overloaded reviewer, the gate that holds two cases, and where the decision
 * reverses — and the memo must draw from the same result.
 */
test("the AP routed pack opens on the comparison, the gate and the reversal", async ({ page }) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-ap-routed").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator("#pack-ap-routed").click();

  await expect(page.locator("#feasible-units")).toHaveText("8 released");
  await expect(page.locator("#requested-state")).toHaveText("Blocked");
  await expect(page.locator("#result-note")).toContainText("authorized_release");
  await expect(page.locator("#comparison-old")).toContainText("Old route: 6 completed");
  await expect(page.locator("#comparison-old")).toContainText("18 min on reviewer");
  // Nineteen reviewer minutes: the old route completes six, the routed week eight, so
  // the strip compares throughput and says it is not comparing minutes.
  await expect(page.locator("#comparison-basis")).toContainText("not compared");
  await expect(page.locator("#comparison-new")).toContainText("Routed: 8 released");
  await expect(page.locator("#comparison-stopper")).toContainText("authorized_release");
  await expect(page.locator("#comparison-reversal")).toContainText("first behind at 5 exceptions");
  await expect(page.locator("#change-list button")).toHaveCount(3);

  // The polite region must read the same routed ledger, not the serial solver.
  const volume = page.locator("#orders-input");
  const live = page.locator("#result-announcement");
  await volume.press("Enter");
  await expect(live).toContainText("8 released, 2 held");
  await expect(live).toContainText("authorized_release");
  await volume.fill("11");
  await volume.press("Enter");
  await expect(live).toContainText("do not add up");
  await expect(page.locator("#result-note")).toContainText("do not add up");
  await volume.fill("10");
  await volume.press("Enter");
  await expect(live).toContainText("8 released, 2 held");

  await page.locator("#open-export").click();
  await page.locator("#doc-disposition").click();
  const preview = page.locator("#export-preview");
  await expect(preview).toContainText("EXC-2055");
  await expect(preview).toContainText("released");
  await expect(preview).toContainText("authorized_release");
});
