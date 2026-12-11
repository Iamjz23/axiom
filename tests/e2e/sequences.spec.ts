import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

const CSV = [
  "case,activity,time",
  "A1,start,2026-01-01T00:00:00Z",
  "A1,complete,2026-01-01T00:10:00Z",
  "A2,start,2026-01-01T00:20:00Z",
  "A2,complete,2026-01-01T00:30:00Z",
  // Empty timestamp cells, not extra columns: a ragged row is now quarantined
  // before it can produce an event (DATA-1), so B1 keeps its two unknown-time rows.
  "B1,start,",
  "B1,complete,",
].join("\n");

/**
 * Handbook DATA-3: the panel states observed order from the stored trace, names
 * the cases whose order is unknown, and never calls the edge causal.
 */
test("an import shows the observed order and its missing-order coverage", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-import").click();
  await expect(page.locator("#import-panel")).toBeVisible();
  await page.locator("#import-text").fill(CSV);
  await page.locator("#import-case-key").selectOption("case");
  await page.locator("#import-activity").selectOption("activity");
  await page.locator("#import-timestamp").selectOption("time");
  await page.locator("#import-time-format").fill("%Y-%m-%dT%H:%M:%SZ");
  await page.locator("#import-preview").click();
  await page.locator("#import-accept").click();
  await expect(page.locator("#import-receipt")).toContainText("Committed receipt");

  const section = page.locator("#import-sequences");
  await expect(section).toBeVisible();
  await expect(section).toContainText("Preceded in this sample");
  await expect(page.locator("#import-sequences-statement")).toContainText("not a causal claim");
  await expect(page.locator("#import-sequences-statement")).toContainText("Import imp_");
  await expect(page.locator("#import-sequences-coverage")).toContainText("2 of 3 cases");
  await expect(page.locator("#import-sequences-coverage")).toContainText("1 missing");
  await expect(page.locator("#import-sequences-coverage")).toContainText("B1");
  await expect(page.locator("#import-sequences-edges")).toContainText("start → complete: 2 case(s)");
  await expect(page.locator("#import-sequences-edges")).toContainText("A1, A2");
});
