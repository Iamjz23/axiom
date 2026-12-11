import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { expect, test, type Page } from "@playwright/test";
import { openSeed, preparePrint } from "./open";

/**
 * W7b / D-69: the three destination artifacts and the post-artifact log.
 *
 * Each page is generated from an ordinary board, downloaded and printed. The
 * withheld-fact leg creates one private source, then reads the downloaded
 * Markdown and the print sheet (the DOM the printer receives): a modeled number
 * that the envelope withholds must not appear in either output. A no-response
 * and a decline are recorded through the log, so the suite proves the failure
 * states, not only a success.
 */

async function downloadMarkdown(page: Page, kind: "interview" | "pilot" | "product"): Promise<string> {
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#download-markdown").click();
  const download = await downloadPromise;
  const path = await download.path();
  return readFile(path, "utf8");
}

async function expectSaved(page: Page): Promise<void> {
  await expect(page.locator("#save-state")).toHaveText("Saved");
}

async function fill(page: Page, id: string, value: string): Promise<void> {
  await page.locator(id).fill(value);
}

async function printText(page: Page, kind: "interview" | "pilot" | "product"): Promise<string> {
  await preparePrint(page, { kind });
  const text = await page.locator("#print-sheet").innerText();
  // The PDF is generated from this sheet by the browser; a one-page proof is
  // asserted so a longer page fails here rather than at the printer.
  const pdf = await page.pdf({ format: "Letter", printBackground: true });
  const document = await PDFDocument.load(pdf);
  expect(document.getPageCount()).toBe(1);
  await page.emulateMedia({ media: "screen" });
  return text;
}

const PRODUCT_BRIEF: Record<string, string> = {
  "#product-version": "ap-exception/3",
  "#product-reviewed-on": "2026-12-08",
  "#product-reviewed-by": "Independent reviewer",
  "#product-applicability": "AP invoice exceptions with one receipt per invoice",
  "#product-operator-role": "The AP lead owns the envelope and may refuse a case",
  "#product-local-measurements": "Measure receipt-match minutes on the buyer's own cases",
  "#product-unsupported": "Refuses invoices with no purchase order",
  "#product-setup": "Two days with the buyer's clerk",
  "#product-overrides": "Local field rename, pinned to the version",
  "#product-failure-modes": "A missing receipt stops the queue; the hold column shows it",
};

const INTERVIEW_BRIEF: Record<string, string> = {
  "#interview-posting": "AP analyst",
  "#interview-posted": "2026-12-01",
  "#interview-publication": "employer site",
  "#interview-sample": "A redacted exception packet with no customer names",
  "#interview-explanation": "I explain which pool binds and what would reverse it",
  "#interview-adverse": "The duplicate release, which the model must hold",
  "#interview-question": "Which exception would you never automate?",
  "#interview-prior": "I reconciled two years of freight invoices at a previous employer",
};

const PILOT_BRIEF: Record<string, string> = {
  "#pilot-exclusions": "Excludes urgent same-day orders and returns",
  "#pilot-ordinary": "EXC-2055, the last ordinary release",
  "#pilot-held": "EXC-2061, held for a missing receipt",
  "#pilot-approver": "Financial controller",
  "#pilot-time-bound": "one paid session inside 14 days",
  "#pilot-decline": "Decline in writing by 19 December 2026 and the offer closes",
};

test("the vertical-product artifact carries its envelope and never calls a fork a paying account", async ({
  page,
}) => {
  await openSeed(page);
  await page.locator("#open-export").click();
  await page.locator("#doc-product").click();
  for (const [id, value] of Object.entries(PRODUCT_BRIEF)) await fill(page, id, value);
  await expectSaved(page);

  await expect(page.locator("#export-preview")).toContainText("Vertical product template");
  for (const heading of [
    "Template, version and permission review",
    "Applicability envelope",
    "Operator role",
    "Local measurements",
    "Unsupported cases",
    "Setup effort",
    "Failure modes",
    "Deployments and paying accounts",
    "What is assumed",
  ]) {
    await expect(page.locator("#export-preview")).toContainText(heading);
  }
  await expect(page.locator("#export-preview")).toContainText("Template version ap-exception/3");
  // The one rule the page may never soften.
  await expect(page.locator("#export-preview")).toContainText(
    "A fork, demo or rehearsal is not a paying account",
  );
  await expect(page.locator("#export-preview")).toContainText("Assumptions are named as assumptions");

  const text = await downloadMarkdown(page, "product");
  expect(text).toContain("# Vertical product template");
  expect(text).toContain("## Applicability envelope");
  expect(text).toContain("AP invoice exceptions with one receipt per invoice");
  expect(text).toContain("A fork, demo or rehearsal is not a paying account");
  expect(text).toContain("Assumptions are named as assumptions");

  const printed = await printText(page, "product");
  expect(printed).toContain("Vertical product template");
  // Print CSS uppercases the section headings; compare without case.
  expect(printed.toLowerCase()).toContain("applicability envelope");
  expect(printed.toLowerCase()).toContain("a fork, demo or rehearsal is not a paying account");
});

test("the interview artifact distinguishes a simulated recommendation from a prior achievement", async ({
  page,
}) => {
  await openSeed(page);
  await page.locator("#open-export").click();
  for (const [id, value] of Object.entries(INTERVIEW_BRIEF)) await fill(page, id, value);
  await expectSaved(page);

  await expect(page.locator("#export-preview")).toContainText("AP analyst (employer site) · dated 2026-12-01");
  await expect(page.locator("#export-preview")).toContainText("Unaided three-minute explanation");
  await expect(page.locator("#export-preview")).toContainText("An adverse case");
  await expect(page.locator("#export-preview")).toContainText("One question for the employer");
  await expect(page.locator("#export-preview")).toContainText(
    "Simulated recommendation: the recommendation on this page is built from the model",
  );
  await expect(page.locator("#export-preview")).toContainText("Prior achievement:");
  await expect(page.locator("#export-preview")).toContainText("the app did not produce it");
  await expect(page.locator("#export-preview")).toContainText("Never attribute a job outcome to this app");
  await expect(page.locator("#export-preview")).toContainText("their order is not evidence");

  const text = await downloadMarkdown(page, "interview");
  expect(text).toContain("Which exception would you never automate?");
  expect(text).toContain("I reconciled two years of freight invoices");
  expect(text).toContain("Never attribute a job outcome to this app");
  expect(text).toContain("their order is not evidence");

  const printed = await printText(page, "interview");
  expect(printed).toContain("SIMULATED RECOMMENDATION");
  expect(printed).toContain("PRIOR ACHIEVEMENT");
  expect(printed).toContain("Never attribute a job outcome to this app");
});

test("the pilot artifact asks for a time-bounded paid pilot or a clear decline", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-export").click();
  await page.locator("#doc-pilot").click();
  await fill(page, "#pilot-fee", "60");
  for (const [id, value] of Object.entries(PILOT_BRIEF)) await fill(page, id, value);
  await expectSaved(page);

  await expect(page.locator("#export-preview")).toContainText("An ordinary case and a held case");
  await expect(page.locator("#export-preview")).toContainText("Ordinary case: EXC-2055");
  await expect(page.locator("#export-preview")).toContainText("Held case: EXC-2061");
  await expect(page.locator("#export-preview")).toContainText("Responsible approver: Financial controller");
  await expect(page.locator("#export-preview")).toContainText("one paid session inside 14 days");
  await expect(page.locator("#export-preview")).toContainText("Decline in writing by 19 December 2026");
  await expect(page.locator("#export-preview")).toContainText("a silence is not an acceptance");
  await expect(page.locator("#export-preview")).toContainText("CAD 60");

  const text = await downloadMarkdown(page, "pilot");
  expect(text).toContain("Ordinary case: EXC-2055");
  expect(text).toContain("Held case: EXC-2061");
  expect(text).toContain("Decline in writing by 19 December 2026");

  const printed = await printText(page, "pilot");
  expect(printed).toContain("Responsible approver");
  expect(printed).toContain("CAD 60");
});

test("a withheld fact never reaches the exported text or the printed sheet", async ({ page }) => {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  const created = await page.request.post(`/api/blueprints/${state.blueprint.id}/sources`, {
    data: { title: "Private note", text: "A private timing note.", share_scope: "private" },
  });
  expect(created.ok()).toBeTruthy();
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();

  // The same three pages, now composed from an envelope that withholds every
  // modeled quantity. The number that the unrestricted page prints must not
  // appear in the downloaded Markdown or on the print sheet.
  await page.locator("#open-export").click();
  for (const [kind, id] of [
    ["interview", "#doc-interview"],
    ["pilot", "#doc-pilot"],
    ["product", "#doc-product"],
  ] as const) {
    await page.locator(id).click();
    await expect(page.locator("#export-preview")).toContainText("withheld", { timeout: 15000 });
    const text = await downloadMarkdown(page, kind);
    expect(text).toContain("withheld");
    expect(text).not.toContain("CAD 72");
    expect(text).not.toContain("6 served");
    const printed = await printText(page, kind);
    expect(printed).toContain("withheld");
    expect(printed).not.toContain("CAD 72");
    expect(printed).not.toContain("6 served");
  }
});

test("the post-artifact log records a decline and a no response, not only a success", async ({ page }) => {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  const blueprintId = state.blueprint.id as string;

  const startChain = async (scope: string): Promise<string> => {
    let response = await page.request.post(`/api/blueprints/${blueprintId}/artifacts`, {
      data: { track: "buyer", kind: "customer_problem", scope, evidence_label: "Call notes" },
    });
    let body = await response.json();
    const engagementId = body.id as string;
    response = await page.request.post(`/api/blueprints/${blueprintId}/artifacts`, {
      data: { kind: "sample_shared", scope, evidence_label: "Call notes", engagement_id: engagementId },
    });
    expect(response.ok()).toBeTruthy();
    response = await page.request.post(`/api/blueprints/${blueprintId}/artifacts`, {
      data: { kind: "scoped_offer", scope, evidence_label: "Call notes", engagement_id: engagementId },
    });
    expect(response.ok()).toBeTruthy();
    return engagementId;
  };
  const declined = await startChain("Pilot conversation A");
  const silent = await startChain("Pilot conversation B");

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-export").click();
  await expect(page.locator("#artifact-tracking")).toBeVisible();
  await fill(page, "#tracking-recorder", "Ana");
  await fill(page, "#tracking-decision-maker", "Financial controller");

  await page.locator("#tracking-engagement").selectOption(declined);
  await page.locator("#track-decline").click();
  await expect(page.locator("#tracking-notice")).toContainText("Decline recorded");

  await page.locator("#tracking-engagement").selectOption(silent);
  await page.locator("#track-no-response").click();
  await expect(page.locator("#tracking-notice")).toContainText("No response recorded");

  const answer = page.locator("#tracking-decline_or_no_response");
  await expect(answer).toContainText("Pilot conversation A");
  await expect(answer).toContainText("Pilot conversation B");
  await expect(answer).toContainText("decision maker: Financial controller");
  await expect(page.locator("#tracking-headline")).toContainText("1 declined");
  await expect(page.locator("#tracking-headline")).toContainText("1 no response");
  // An unobserved slot is a state, not a zero.
  await expect(page.locator("#tracking-signed_scope")).toHaveAttribute("data-state", "unobserved");

  // The record is the server's: a reload keeps both answers.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-export").click();
  await expect(page.locator("#tracking-decline_or_no_response")).toContainText("Pilot conversation A");
  await expect(page.locator("#tracking-decline_or_no_response")).toContainText("Pilot conversation B");
});