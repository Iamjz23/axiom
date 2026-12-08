import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook section 4: "Stream the file through the local service. Track a bounded
 * temporary file and an import ID. Commit only after source, row counts and
 * normalized units are confirmed. Cancellation removes temporary staging."
 */
test("a file streams to staging, previews, commits and consumes its staging", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-import").click();
  await expect(page.locator("#import-panel")).toBeVisible();

  const csv = [
    "case_key,quantity,unit_price,activity,timestamp",
    "ORD-1,1,4200,start,2026-12-01T09:00:00",
    "ORD-1,1,4200,complete,2026-12-01T11:00:00",
    "ORD-2,1,4200,start,2026-12-01T09:30:00",
  ].join("\n");

  await page.locator("#import-file").setInputFiles({
    name: "orders.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv, "utf-8"),
  });
  // The file is staged, not pasted: the receipt names its size and digest.
  await expect(page.locator("#import-staged")).toContainText("bytes");
  await expect(page.locator("#import-staged")).toContainText("nothing is parsed until the preview");

  // The columns arrive with the staged file, so the mapping selects them.
  await page.locator("#import-case-key").selectOption("case_key");
  await page.locator("#import-quantity").selectOption("quantity");
  await page.locator("#import-unit-price").selectOption("unit_price");
  await page.locator("#import-activity").selectOption("activity");
  await page.locator("#import-timestamp").selectOption("timestamp");
  await page.locator("#import-time-format").fill("%Y-%m-%dT%H:%M:%S");
  await page.locator("#import-time-zone").fill("UTC");
  await page.locator("#import-preview").click();
  await expect(page.locator("#import-summary")).toContainText("3 imported");
  await expect(page.locator("#import-summary")).toContainText("2 case(s)");

  await page.locator("#import-accept").click();
  await expect(page.locator("#import-receipt")).toContainText("Committed receipt");
  await expect(page.locator("#import-receipt")).toContainText("3 row(s)");
  // A committed import consumes its staging file.
  await expect(page.locator("#import-staged")).toHaveCount(0);
});
