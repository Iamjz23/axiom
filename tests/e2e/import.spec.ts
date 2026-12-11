import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

// The published basket for invoice 536365: seven lines, forty units, GBP 139.12.
// Line items are synthetic; the original workbook is not in this workspace.
const CSV = [
  "InvoiceNo,StockCode,Quantity,InvoiceDate,UnitPrice",
  "536365,85123A,6,2026-12-06 09:15,2.55",
  "536365,71053,6,2026-12-06 09:15,3.39",
  "536365,84406B,8,2026-12-06 09:15,2.75",
  "536365,84029G,6,2026-12-06 09:15,3.39",
  "536365,84029E,6,2026-12-06 09:15,3.39",
  "536365,22752,2,2026-12-06 09:15,7.65",
  "536365,21730,6,2026-12-06 09:15,4.25",
  "C536379,D,-1,2026-12-06 11:40,2.55",
  ",22632,1,2026-12-06 12:00,6.10",
].join("\n");

/**
 * Handbook section 4 and 9 item 4: a preview names its counts and writes
 * nothing; acceptance is one idempotent batch and the branch is untouched.
 */
test("an import previews its cohort, commits once and replays on retry", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-import").click();
  await expect(page.locator("#import-panel")).toBeVisible();
  await page.locator("#import-text").fill(CSV);
  await page.locator("#import-currency").fill("GBP");
  await page.locator("#import-case-key").selectOption("InvoiceNo");
  await page.locator("#import-quantity").selectOption("Quantity");
  await page.locator("#import-unit-price").selectOption("UnitPrice");
  await page.locator("#import-timestamp").selectOption("InvoiceDate");
  await page.locator("#import-time-format").fill("%Y-%m-%d %H:%M");

  await page.locator("#import-preview").click();
  await expect(page.locator("#import-summary")).toContainText("9 rows");
  await expect(page.locator("#import-summary")).toContainText("7 imported");
  await expect(page.locator("#import-summary")).toContainText("1 excluded");
  await expect(page.locator("#import-summary")).toContainText("1 case(s)");
  await expect(page.locator("#import-summary")).toContainText("40 unit(s)");
  await expect(page.locator("#import-summary")).toContainText("GBP 139.12");
  // A negative quantity is a cancellation, and a missing key keeps its row.
  await expect(page.locator("#import-problems")).toContainText("Line 10: missing case key");
  await expect(page.locator("#import-preview-result")).toContainText("GBP is preserved in the source layer");
  // The branch did not move: a preview writes nothing.
  await expect(page.locator("#feasible-units")).toHaveText("6 served");

  await page.locator("#import-accept").click();
  await expect(page.locator("#import-receipt")).toContainText("Committed receipt");
  const firstReceipt = (await page.locator("#import-receipt").textContent()) ?? "";

  // The identical retry replays the same receipt instead of importing twice.
  await page.locator("#import-accept").click();
  await expect(page.locator("#import-receipt")).toContainText("Replayed receipt");
  const secondReceipt = (await page.locator("#import-receipt").textContent()) ?? "";
  const id = /imp_[a-z0-9]+/.exec(firstReceipt)?.[0];
  expect(id).toBeTruthy();
  expect(secondReceipt).toContain(id as string);
  await expect(page.locator("#import-receipt")).toContainText("The branch was not changed");

  // The file is now a source version the reader can reopen.
  await page.getByRole("button", { name: "Close" }).first().click();
  await page.locator("#open-sources").click();
  await expect(page.locator("#source-list")).toContainText("Imported file");
});

test("a changed mapping needs its own preview before it can commit", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-import").click();
  await page.locator("#import-text").fill(CSV);
  await page.locator("#import-currency").fill("GBP");
  await page.locator("#import-case-key").selectOption("InvoiceNo");
  await page.locator("#import-preview").click();
  // Without a quantity column the cancellation is an ordinary line here.
  await expect(page.locator("#import-summary")).toContainText("2 case(s)");

  // Switching the case key invalidates the previewed fingerprint.
  await page.locator("#import-case-key").selectOption("StockCode");
  await expect(page.locator("#import-preview-result")).toHaveCount(0);
  await page.locator("#import-preview").click();
  await expect(page.locator("#import-summary")).toContainText("9 case(s)");
  await page.locator("#import-accept").click();
  await expect(page.locator("#import-receipt")).toContainText("Committed receipt");
});

/**
 * Handbook 5 step 7: "Expose the four row locators, scope and missing cases ...
 * A reviewer can reopen a source or row behind a claim." The stored trace is the
 * proof, so the journey checks the actual line text, not just that a panel opened.
 */
test("a case row reopens the stored lines behind the claim", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-import").click();
  await expect(page.locator("#import-panel")).toBeVisible();
  await page.locator("#import-text").fill(CSV);
  await page.locator("#import-currency").fill("GBP");
  await page.locator("#import-case-key").selectOption("InvoiceNo");
  await page.locator("#import-quantity").selectOption("Quantity");
  await page.locator("#import-unit-price").selectOption("UnitPrice");
  await page.locator("#import-timestamp").selectOption("InvoiceDate");
  await page.locator("#import-time-format").fill("%Y-%m-%d %H:%M");
  await page.locator("#import-preview").click();
  await expect(page.locator("#import-summary")).toContainText("7 imported");

  // Before a commit there are no stored events to reopen.
  await expect(page.locator("#reopen-536365")).toBeDisabled();
  await page.locator("#import-accept").click();
  await expect(page.locator("#import-receipt")).toContainText("Committed receipt");

  await page.locator("#reopen-536365").click();
  const reopened = page.locator("#reopened-case");
  await expect(reopened).toBeVisible();
  await expect(reopened).toContainText("Case 536365");
  await expect(reopened).toContainText("version 1");
  // The exact rows, in the file's own words.
  await expect(reopened).toContainText("line 2");
  await expect(reopened).toContainText("536365,85123A,6,2026-12-06 09:15,2.55");
  await expect(reopened).toContainText("line 8");
  await expect(reopened).toContainText("536365,21730,6,2026-12-06 09:15,4.25");
  await page.locator("#close-reopened").click();
  await expect(reopened).toHaveCount(0);
});

/**
 * Handbook 4 line 191: "Store parent/child object relationships when ... one
 * purchase order has multiple items." The mapping now offers a parent column, and
 * the reopened case names it beside its siblings.
 */
test("an import maps a parent column and the case names its siblings", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-import").click();
  await expect(page.locator("#import-panel")).toBeVisible();
  const csv = [
    "OrderNo,InvoiceNo,StockCode,Quantity,InvoiceDate,UnitPrice",
    "PO-1,536365,85123A,6,2026-12-06 09:15,2.55",
    "PO-1,536366,71053,6,2026-12-06 09:15,3.39",
    "PO-1,536367,84406B,8,2026-12-06 09:15,2.75",
  ].join("\n");
  await page.locator("#import-text").fill(csv);
  await page.locator("#import-currency").fill("GBP");
  await page.locator("#import-case-key").selectOption("InvoiceNo");
  await page.locator("#import-quantity").selectOption("Quantity");
  await page.locator("#import-unit-price").selectOption("UnitPrice");
  await page.locator("#import-timestamp").selectOption("InvoiceDate");
  await page.locator("#import-time-format").fill("%Y-%m-%d %H:%M");
  await page.locator("#import-parent").selectOption("OrderNo");
  await page.locator("#import-preview").click();
  await expect(page.locator("#import-summary")).toContainText("3 case(s)");
  await page.locator("#import-accept").click();
  await expect(page.locator("#import-receipt")).toContainText("Committed receipt");

  await page.locator("#reopen-536365").click();
  const parent = page.locator("#reopened-parent");
  await expect(parent).toContainText("PO-1");
  await expect(parent).toContainText("536366");
  await expect(parent).toContainText("536367");
});
/**
 * R5-1: a quoted field that spans lines moves every later record down the file. The
 * reopened case must show the WHOLE record from its physical lines, not the line a
 * record count points at. (Written, not run: no Playwright in this environment.)
 */
test("a case after a multi-line quoted field reopens its whole record", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-import").click();
  const csv = [
    "InvoiceNo,StockCode,Quantity,UnitPrice,Note",
    "A1,85123A,1,2.00,plain",
    'A2,71053,2,3.00,"first line',
    "second line",
    'third line"',
    "A3,84406B,3,4.00,plain",
  ].join("\n");
  await page.locator("#import-text").fill(csv);
  await page.locator("#import-currency").fill("CAD");
  await page.locator("#import-case-key").selectOption("InvoiceNo");
  await page.locator("#import-quantity").selectOption("Quantity");
  await page.locator("#import-unit-price").selectOption("UnitPrice");
  await page.locator("#import-preview").click();
  await expect(page.locator("#import-summary")).toContainText("3 imported");
  await page.locator("#import-accept").click();
  await expect(page.locator("#import-receipt")).toContainText("Committed receipt");

  await page.locator("#reopen-A2").click();
  const reopened = page.locator("#reopened-case");
  await expect(reopened).toContainText("lines 3-5 (record 2)");
  await expect(reopened).toContainText("second line");
  await expect(reopened).toContainText('third line"');
  await page.locator("#close-reopened").click();

  await page.locator("#reopen-A3").click();
  await expect(reopened).toContainText("line 6 (record 3)");
  await expect(reopened).toContainText("A3,84406B,3,4.00,plain");
  await expect(reopened).not.toContainText("third line");
});

/**
 * R5-2 / handbook DATA-1 acceptance: quantities 1.9 and abc give zero eligible rows and
 * two explained issues; the preview shows them and offers nothing to accept.
 * (Written, not run.)
 */
test("a file with no eligible row previews its two issues and cannot be accepted", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-import").click();
  const csv = ["InvoiceNo,StockCode,Quantity,UnitPrice", "N1,85123A,1.9,2.00", "N2,71053,abc,3.00"].join("\n");
  await page.locator("#import-text").fill(csv);
  await page.locator("#import-currency").fill("CAD");
  await page.locator("#import-case-key").selectOption("InvoiceNo");
  await page.locator("#import-quantity").selectOption("Quantity");
  await page.locator("#import-unit-price").selectOption("UnitPrice");
  await page.locator("#import-preview").click();
  await expect(page.locator("#import-summary")).toContainText("0 imported");
  await expect(page.locator("#import-summary")).toContainText("2 quarantined");
  await expect(page.locator("#import-problems")).toContainText("Line 2: quantity is fractional");
  await expect(page.locator("#import-problems")).toContainText("Line 3: quantity is not a whole number");
  await expect(page.locator("#import-accept")).toBeDisabled();
  await expect(page.locator("#import-nothing-eligible")).toBeVisible();
});

/**
 * R6-4: a byte-order mark before a QUOTED first header must not turn the first column
 * name into `"InvoiceNo"` with its quotes, which the mapping then cannot find.
 * (Written, not run.)
 */
test("a quoted header after a byte-order mark offers clean column names and previews", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-import").click();
  const csv = ['﻿"InvoiceNo","StockCode","Quantity","UnitPrice"', "B1,85123A,1,2.00", "B2,71053,2,3.00"].join("\r\n");
  await page.locator("#import-text").fill(csv);
  await page.locator("#import-currency").fill("CAD");
  await page.locator("#import-case-key").selectOption("InvoiceNo");
  await page.locator("#import-quantity").selectOption("Quantity");
  await page.locator("#import-unit-price").selectOption("UnitPrice");
  await page.locator("#import-preview").click();
  await expect(page.locator("#import-summary")).toContainText("2 imported");
  await expect(page.locator("#import-error")).toHaveCount(0);
});

/**
 * R6-2: timestamps written day/month/year across a month boundary order by the parsed
 * instant. As text `10/02/2026` sorts before `9/03/2026`; the observed order must not.
 * (Written, not run.)
 */
test("day-first dates across a month boundary give the observed order by time, not text", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-import").click();
  const csv = [
    "InvoiceNo,Step,Quantity,UnitPrice,At",
    "D1,pack,1,2.00,10/02/2026",
    "D1,ship,1,2.00,09/03/2026",
    "D1,open,1,2.00,28/01/2026",
  ].join("\n");
  await page.locator("#import-text").fill(csv);
  await page.locator("#import-currency").fill("CAD");
  await page.locator("#import-case-key").selectOption("InvoiceNo");
  await page.locator("#import-quantity").selectOption("Quantity");
  await page.locator("#import-unit-price").selectOption("UnitPrice");
  await page.locator("#import-activity").selectOption("Step");
  await page.locator("#import-timestamp").selectOption("At");
  await page.locator("#import-time-format").fill("%d/%m/%Y");
  await page.locator("#import-time-zone").fill("+00:00");
  await page.locator("#import-preview").click();
  await page.locator("#import-accept").click();
  await expect(page.locator("#import-receipt")).toContainText("Committed receipt");
  const edges = page.locator("#import-sequences-edges");
  await expect(edges.locator('[data-edge="open>pack"]')).toBeVisible();
  await expect(edges.locator('[data-edge="pack>ship"]')).toBeVisible();
  await expect(edges.locator('[data-edge="ship>open"]')).toHaveCount(0);
});
