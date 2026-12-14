import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";
import { openAccounting, openSeed } from "./open";

/** W4a.3-.6 (UX-02): strip follows main metric, masked routed strip, wire inspector lifecycle, outline, survivor focus. Expected values stated before running. */
async function openRoutedAp(page: import("@playwright/test").Page) {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-ap-routed").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator("#pack-ap-routed").click();
  // Ten exceptions, eight standard + two exception, nineteen reviewer minutes:
  // the routed week releases eight and holds two on the undecided release gate.
  await expect(page.locator("#feasible-units")).toHaveText("8 released");
}

test("AP routed strip leads with throughput and Predict withholds routed answers", async ({ page }) => {
  await openRoutedAp(page);
  await expect(page.locator('section[aria-label="Routed weekly result"]')).toHaveAttribute("data-metric", "throughput");
  await expect(page.locator("#strip-headline")).toHaveText("Cases released / week");
  await expect(page.locator("#feasible-units")).toHaveText("8 released");
  await expect(page.locator("#contribution")).toHaveText("unknown");
  await page.locator("#predict-button").click();
  await expect(page.locator("#requested-load")).toHaveText("•••");
  // The status word AND its colour class answer the question, so both are masked.
  await expect(page.locator("#requested-state")).toHaveText("•••");
  await expect(page.locator("#requested-state")).not.toHaveAttribute("class", /badge--/);
  await expect(page.locator("#feasible-units")).toHaveText("•••");
  await expect(page.locator("#contribution")).toHaveText("•••");
  await expect(page.locator("#result-note")).toContainText("Predict before revealing");
  await expect(page.locator("#routed-comparison")).toHaveCount(0);
  await expect(page.locator("#pool-table")).not.toContainText("Fits");
  await expect(page.locator("#pool-table")).not.toContainText("Blocked");
  await expect(page.locator("#pool-table")).not.toContainText("min");
});

test("seed strip is contribution metric and accounting contribution stays unknown", async ({ page }) => {
  await openSeed(page);
  await expect(page.locator('section[aria-label="Weekly result"]')).toHaveAttribute("data-metric", "contribution");
  await openAccounting(page);
  await expect(page.locator('section[aria-label="Weekly result"]')).toHaveAttribute("data-metric", "contribution");
  await expect(page.locator("#contribution")).toHaveText("unknown");
  // The headline names the metric the case asks about; the value is the withheld
  // one, so no modeled amount appears next to it.
  await expect(page.locator("#strip-headline")).toHaveText("Modeled contribution / week");
  // The strip carries the observation period the demand card records, and the
  // run status names the saved revision the numbers came from.
  await expect(page.locator("#strip-period")).toHaveText("Period: not recorded");
  await expect(page.locator("#strip-run-status")).toContainText("Saved, revision");
  await openSeed(page);
  await page.getByRole("article", { name: /Demand: Shelf-label orders/ }).click();
  await page.locator("#field-period").fill("week of 7 June");
  await expect(page.locator("#strip-period")).toHaveText("Period: week of 7 June");
});

test("removing a wire from the list keeps focus on the nearest remaining wire", async ({ page }) => {
  await openSeed(page);
  const rows = page.locator(".wire-list li");
  const count = await rows.count();
  expect(count).toBeGreaterThan(1);
  // Remove the last, unselected wire: its row disappears, so focus must land on
  // the previous wire's Inspect button rather than fall back to the document.
  const lastId = (await rows.last().locator("button[id^=\"delete-\"]").getAttribute("id"))!.slice("delete-".length);
  await page.locator("#delete-" + lastId).click();
  await expect(page.locator("#delete-" + lastId)).toHaveCount(0);
  // Focus lands in the click handler (not on a timer), so it is already settled when the
  // row is gone; poll anyway so the check reads the settled state rather than one instant.
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.id ?? ""))
    .toMatch(/^select-/);
  await expect(page.locator("#result-announcement")).toContainText("Wire removed");
});

test("wire inspect, node-select clears it, remove and undo/redo restore and drop the wire", async ({ page }) => {
  await openSeed(page);
  await page.locator(".wire-list [id^=\"select-\"]").first().click();
  await expect(page.getByTestId("edge-inspector")).toBeVisible();
  const edgeId = await page.getByTestId("edge-inspector").getAttribute("data-edge");
  expect(edgeId).toBeTruthy();
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await expect(page.getByTestId("edge-inspector")).toHaveCount(0);
  await page.locator("#select-" + edgeId).click();
  await expect(page.getByTestId("edge-inspector")).toBeVisible();
  await page.locator("#remove-selected-edge").click();
  await expect(page.getByTestId("edge-inspector")).toHaveCount(0);
  await expect(page.locator("#delete-" + edgeId)).toHaveCount(0);
  await page.locator("#undo-edit").click();
  await expect(page.locator("#delete-" + edgeId)).toBeVisible();
  // Undo restores the wire but not its selection: the inspector must stay closed.
  await expect(page.getByTestId("edge-inspector")).toHaveCount(0);
  await page.locator("#redo-edit").click();
  await expect(page.locator("#delete-" + edgeId)).toHaveCount(0);
  await expect(page.getByTestId("edge-inspector")).toHaveCount(0);
});

test("removing the selected wire has one announcement and focuses its survivor", async ({ page }) => {
  await openSeed(page);
  await page.locator("#select-flow-print-score").click();
  await expect(page.getByTestId("edge-inspector")).toBeVisible();
  const edgeId = await page.getByTestId("edge-inspector").getAttribute("data-edge");
  // Remove through the list, not the inspector: the list must defer to deleteEdge
  // so the survivor message is not overwritten by a generic "Wire removed".
  await page.locator("#delete-" + edgeId).click();
  await expect(page.getByTestId("edge-inspector")).toHaveCount(0);
  await expect(page.locator("#result-announcement")).toContainText("was removed; focus moved to");
  await expect(page.locator("#result-announcement")).not.toContainText("Wire removed.");
  const focused = await page.evaluate(() => document.activeElement?.closest(".react-flow__node")?.getAttribute("data-id") ?? "none");
  expect(focused).not.toBe("none");
});

test("outline search filters rows and a row click selects the card", async ({ page }) => {
  await openSeed(page);
  await page.locator("#outline-search").fill("Print");
  await expect(page.locator("#graph-outline [data-outline-id]")).toHaveCount(1);
  await expect(page.locator("#graph-outline")).toContainText("Print labels");
  await page.locator("#outline-search").fill("zzz-no-match");
  await expect(page.locator("#outline-empty")).toBeVisible();
  await page.locator("#outline-search").fill("");
  // One roving tab stop, and ArrowDown moves it to the next row (UX-07).
  expect(await page.locator("#graph-outline [data-outline-id][tabindex=\"0\"]").count()).toBe(1);
  const outlineIds = await page
    .locator("#graph-outline [data-outline-id]")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-outline-id") ?? ""));
  expect(outlineIds.length).toBeGreaterThan(1);
  await page.locator("#outline-" + outlineIds[0]).focus();
  await page.keyboard.press("ArrowDown");
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-outline-id"))).toBe(
    outlineIds[1],
  );
  await page.locator("#outline-print").click();
  await expect(page.locator("#outline-print")).toHaveAttribute("aria-current", "true");
  await expect(page.locator("#field-active-minutes")).toHaveValue("12");
});

test("deleting the selected card focuses the nearest survivor and announces it", async ({ page }) => {
  await openSeed(page);
  await page.getByRole("article", { name: /Process: Print labels/ }).click();
  await expect(page.locator("#field-active-minutes")).toHaveValue("12");
  await page.locator("#delete-node").click();
  await expect(page.locator("#result-announcement")).toContainText("Print labels");
  await expect(page.locator("#result-announcement")).toContainText("was removed; focus moved to");
  const focusedId = await page.evaluate(() => document.activeElement?.closest(".react-flow__node")?.getAttribute("data-id") ?? "none");
  expect(focusedId).toBe("challenge");
});