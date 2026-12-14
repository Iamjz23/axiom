import { visitProof } from "./proof";
import { expect, test, type Page } from "@playwright/test";

/** The catalog lives in the empty start gate, or in a drawer while a case is open. */
async function openLibrary(page: Page) {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (await page.locator("#scenario-library").count()) return;
  await page.locator("#open-library").click();
  await expect(page.locator("#library-panel")).toBeVisible();
}

/**
 * Handbook section 3 and section 9 item 3: the start screen is a catalog
 * organized by decisions. A keyboard user finds a case by its business problem,
 * traces its work unit, makes a prediction and reopens the last branch — and a
 * project switch cannot carry another case's unit, currency or claims.
 */

test("a case is found by its decision, opened, predicted and reopened", async ({ page }) => {
  await openLibrary(page);

  // Search by the business problem, not by the case title. The routed AP pack is
  // a second answer to "invoice": the catalog lists both, side by side.
  await page.locator("#library-search").fill("invoice");
  await expect(page.locator("#library-cards [data-pack]")).toHaveCount(2);
  await expect(page.locator('[data-pack="ap-exception"]')).toContainText(
    "Release or hold an invoice exception?",
  );
  await expect(page.locator('[data-pack="ap-routed"]')).toContainText(
    "Which exceptions take the short path?",
  );
  await page.locator("#library-search").fill("carrier");
  await expect(page.locator("#library-cards [data-pack]")).toHaveCount(1);
  await expect(page.locator('[data-pack="freight-load"]')).toContainText(
    "Can this load be accepted at these terms?",
  );
  await page.locator("#library-search").fill("no such decision");
  await expect(page.locator("#library-empty")).toBeVisible();
  await page.locator("#library-search").fill("");
  await expect(page.locator("#library-cards [data-pack]")).toHaveCount(9);

  // The pack instantiates the same editable graph shape, with its own unit.
  await page.locator("#pack-ap-exception").click();
  await expect(page.locator("#case-brief")).toContainText("Finance operations");
  await expect(page.locator("#case-brief")).toContainText("invoice exception");
  await expect(page.locator("#feasible-units")).toHaveText("15 served");
  await expect(page.locator("#contribution")).toHaveText("unknown");
  await expect(page.locator("#requested-load")).toContainText("20 exceptions");

  // The prediction is this case's question, not the print shop's.
  await page.locator('[data-family="process"]').first().click();
  await expect(page.locator("#predict-button")).toBeVisible();
  await page.locator("#predict-button").click();
  await expect(page.locator("#predict-panel")).toBeVisible();
  await expect(page.locator("#predict-question")).toContainText("At 20 exceptions");
  await page.locator("#predict-short").click();
  await expect(page.locator("#predict-result")).toContainText("Only 15 of 20 exceptions fit");
  await expect(page.locator("#predict-result")).toContainText("clerk");

  // A fork of this case keeps its own contract.
  await page.locator("#fork-name").fill("Prefilled evidence");
  await page.locator("#fork-button").click();
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  const branch = await page.locator("#branch-select").inputValue();
  const graph = await page.evaluate(async (id) => {
    const response = await fetch(`/api/branches/${id}`);
    return (await response.json()).graph;
  }, branch);
  expect(graph.nodes.every((node: { id: string }) => node.id.startsWith("ap-"))).toBe(true);

  // Switch to the retail case: nothing of the AP unit or currency follows it.
  await page.locator("#open-library").click();
  await expect(page.locator("#library-panel")).toBeVisible();
  await page.locator("#pack-retail-order").click();
  await expect(page.locator("#case-brief")).toContainText("Retail operations");
  await expect(page.locator("#feasible-units")).toHaveText("12 served");
  // The variable charge is inside the number now: 12 paid orders do not cover
  // the store's week, and the card prints the deficit rather than a gross margin.
  await expect(page.locator("#contribution")).toHaveText("-CAD 66");
  await expect(page.locator("#requested-load")).toContainText("12 orders");

  // Reopening the last branch restores the case, not a stale one.
  await page.locator("#open-library").click();
  await expect(page.locator("#library-panel")).toBeVisible();
  await page
    .locator("#library-recent li")
    .filter({ hasText: "Invoice exceptions" })
    .first()
    .getByRole("button")
    .click();
  await expect(page.locator("#case-brief")).toContainText("Finance operations");
  await expect(page.locator("#feasible-units")).toHaveText("15 served");
});

test("a USD branch asks for its own price and wage, not CAD", async ({ page }) => {
  await openLibrary(page);
  await page.locator("#pack-retail-order").click();
  await expect(page.locator("#feasible-units")).toHaveText("12 served");
  await page.locator('[data-family="economics"]').first().click();
  await page.locator("#field-currency").selectOption("USD");
  await page.locator('[data-family="demand"]').first().click();
  await expect(page.locator("#field-price")).toBeVisible();
  const demandText = await page.getByTestId("inspector-body").innerText();
  expect(demandText).toContain("USD");
  expect(demandText).not.toContain("CAD");
  await page.locator('[data-family="process"]').first().click();
  const processText = await page.getByTestId("inspector-body").innerText();
  expect(processText).toContain("USD / order");
  expect(processText).not.toContain("CAD / order");

  // The canvas card reads the same contract: it used to print a literal "CAD".
  const processCard = page.locator('[data-family="process"]').first();
  await expect(processCard).toContainText("USD");
  await expect(processCard).not.toContainText("CAD");
});

/**
 * Handbook 3, first 15 minutes: "A frozen prediction, visible denominator and a
 * side-by-side case comparison." The pack carried the cases and nothing showed
 * them, so the comparison the handbook asks for had no surface.
 */
test("the case brief compares the ordinary case with the exception", async ({ page }) => {
  await openLibrary(page);
  await page.locator("#pack-ap-exception").click();
  await expect(page.locator("#feasible-units")).toHaveText("15 served");

  await page.locator("#case-contract summary").click();
  const comparison = page.locator("#case-comparison");
  await expect(comparison).toBeVisible();
  await expect(comparison).toHaveAttribute("data-comparable", "true");
  await expect(page.locator("#case-denominator")).toContainText("declared");
  await expect(comparison.locator('tr[data-kind="ordinary"]')).toBeVisible();
  await expect(comparison.locator('tr[data-kind="exception"]')).toBeVisible();
});
