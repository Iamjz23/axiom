import { expect, test, type Page } from "@playwright/test";
import { openSeed } from "./open";

/**
 * F-08 / W3b: the Field outcomes panel reads the value ledger of the notebook's
 * buyer engagement. The worked example is the handbook's: 2,400 settled, 300
 * refunded and 450 of external cost paid = 1,650 before owner labour; twenty
 * delivery hours at 50 an hour is a 1,000 assumption, so the estimate after it
 * is 650. The panel shows the distinct metric ids and says what was excluded.
 */
async function post(page: Page, path: string, data: Record<string, unknown>) {
  const response = await page.request.post(path, { data });
  if (!response.ok()) throw new Error(`${path}: ${response.status()} ${await response.text()}`);
  return response.json();
}

test("the Field outcomes panel reads the cash bridge and leaves synthetic out", async ({ page }) => {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  const blueprintId = state.blueprint.id as string;
  const orderSource = await post(page, `/api/blueprints/${blueprintId}/sources`, {
    title: "Signed order",
    text: "Order accepted at 2,400 CAD, net 30.",
  });
  const receiptSource = await post(page, `/api/blueprints/${blueprintId}/sources`, {
    title: "Bank receipt",
    text: "2,400 CAD settled on 2026-11-20.",
  });
  const refundSource = await post(page, `/api/blueprints/${blueprintId}/sources`, {
    title: "Refund advice",
    text: "300 CAD refunded on 2026-11-27.",
  });

  const engagement = await post(page, `/api/blueprints/${blueprintId}/artifacts`, {
    track: "buyer",
    kind: "customer_problem",
    scope: "The buyer cannot see which exceptions were released",
    evidence_label: "Northwind Traders budget owner",
  });
  const engagementId = engagement.id as string;
  const next = (data: Record<string, unknown>) =>
    post(page, `/api/blueprints/${blueprintId}/artifacts`, { engagement_id: engagementId, ...data });
  await next({
    kind: "sample_shared",
    scope: "A sample of four released exceptions",
    evidence_label: "Sample shared with the buyer",
  });
  await next({
    kind: "scoped_offer",
    scope: "One site, four weeks of exceptions",
    amount_minor: "240000",
    currency: "CAD",
    evidence_label: "Offer quoted at 2,400 CAD",
  });
  await next({
    kind: "signed_order",
    scope: "Signed order for 2,400 CAD",
    amount_minor: "240000",
    currency: "CAD",
    evidence_source_id: orderSource.id,
  });
  await next({
    kind: "invoice",
    scope: "Invoice for 2,400 CAD",
    amount_minor: "240000",
    currency: "CAD",
    occurred_on: "2026-12-01",
    evidence_source_id: orderSource.id,
  });
  await next({
    kind: "cash_receipt",
    scope: "Settlement received, 2,400 CAD",
    amount_minor: "240000",
    currency: "CAD",
    occurred_on: "2026-12-02",
    evidence_source_id: receiptSource.id,
  });
  await next({
    kind: "refund",
    scope: "Refund of 300 CAD",
    amount_minor: "30000",
    currency: "CAD",
    occurred_on: "2026-11-27",
    evidence_source_id: refundSource.id,
  });
  await post(page, `/api/engagements/${engagementId}/ledger-entries`, {
    entry_kind: "external_cost",
    category: "Subcontracted review",
    amount_minor: "45000",
    currency: "CAD",
    evidence_source_id: orderSource.id,
  });
  await post(page, `/api/engagements/${engagementId}/ledger-entries`, {
    entry_kind: "imputed_labor",
    category: "Owner delivery",
    labor_minutes: "1200",
    labor_rate_minor_per_hour: "5000",
    currency: "CAD",
    assumption_note: "Twenty delivery hours at 50 an hour, valued by the operator.",
    paid_costs_include_labor: false,
  });

  await page.locator("#open-outcomes").click();
  await expect(page.locator("#outcome-panel")).toBeVisible();
  await expect(page.locator("#value-ledger-engagement")).toBeVisible();
  await expect(page.locator("#value-ledger-engagement option")).toHaveCount(1);
  await expect(page.locator('[data-metric="accepted_offer"]')).toContainText("CAD 2,400.00");
  await expect(page.locator('[data-metric="actual_cash"]')).toContainText("CAD 2,400.00");
  await expect(page.locator('[data-metric="refunded_cash"]')).toContainText("CAD 300.00");
  await expect(page.locator('[data-metric="external_cost_paid"]')).toContainText("CAD 450.00");
  await expect(page.locator('[data-metric="net_retained_cash"]')).toContainText("CAD 1,650.00");
  await expect(page.locator('[data-metric="imputed_labor_value"]')).toContainText("CAD 1,000.00");
  await expect(page.locator('[data-metric="economic_estimate_after_labor"]')).toContainText(
    "CAD 650.00",
  );
  await expect(page.locator("#value-ledger-display")).toHaveText(
    "CAD 2,400.00 - CAD 300.00 - CAD 450.00 = CAD 1,650.00 before owner labour",
  );
  await expect(page.locator("#value-ledger-metric-ids")).toHaveAttribute(
    "data-metrics",
    /net_retained_cash/,
  );
  await expect(page.locator("#value-ledger-metric-ids")).toContainText("imputed_labor_value");
  await expect(page.locator("#value-ledger-synthetic")).toContainText("Synthetic excluded");
  await expect(page.locator("#value-ledger-synthetic")).toHaveAttribute("data-synthetic", "no");
});
