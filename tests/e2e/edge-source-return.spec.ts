import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * UX-04 acceptance: two similar arrows connect the same role and process, one
 * for approval and one for material. A person identifies both without colour,
 * isolates the affected cohort (or is told an annotation carries none), opens
 * the source and returns to the same selection.
 */
test("two similar annotations are told apart without colour, open the source and return to the same wire", async ({
  page,
}) => {
  await openSeed(page);

  const addAnnotation = async (label: "material" | "decision") => {
    await page.selectOption("#connect-source", "demand");
    await page.selectOption("#connect-relation", "context");
    await page.selectOption("#connect-context-label", label);
    await page.selectOption("#connect-target", "print");
    await page.locator("#connect-button").click();
  };
  await addAnnotation("material");
  await addAnnotation("decision");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  // A claim with an anchored source, attached to the process both arrows touch.
  await page.locator('.react-flow__node[data-id="print"]').click();
  await page.locator("#open-sources").click();
  await page.locator("#source-title").fill("Approval log");
  await page.locator("#source-text").fill("The desk lead approves every label run before material is drawn.");
  await page.locator("#save-source").click();
  await page.locator("#source-list button").first().click();
  await page.evaluate(() => {
    const body = document.querySelector<HTMLTextAreaElement>("#source-body");
    if (!body) throw new Error("no source body");
    body.focus();
    body.setSelectionRange(4, 49);
    body.dispatchEvent(new Event("select", { bubbles: true }));
  });
  await page.locator("#use-selection").click();
  await expect(page.locator("#locate-result")).toContainText("matched");
  await page.locator("#attach-claim").click();
  await expect(page.locator("#attach-note")).toContainText("Attached as");
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);

  const materialId = "wire-context-demand-print-material";
  const decisionId = "wire-context-demand-print-decision";

  // Without colour: a text label and a different line pattern each.
  await expect(page.locator(`[data-edge-label="${materialId}"]`)).toContainText("annotation: material");
  await expect(page.locator(`[data-edge-label="${decisionId}"]`)).toContainText("annotation: decision");
  const dash = (edgeClass: string) =>
    page
      .locator(`.react-flow__edge.${edgeClass} path.react-flow__edge-path`)
      .first()
      .evaluate((path) => getComputedStyle(path as SVGPathElement).strokeDasharray);
  expect(await dash("edge-annotation--material")).not.toBe(await dash("edge-annotation--decision"));

  for (const [wireId, kind] of [
    [materialId, "material"],
    [decisionId, "decision"],
  ] as const) {
    await page.locator(`#select-${wireId}`).click();
    const inspector = page.locator("#edge-inspector");
    await expect(inspector).toHaveAttribute("data-edge", wireId);
    await expect(page.locator("#edge-relation")).toContainText(`Annotation: ${kind}`);
    // An annotation states that it carries no cohort instead of faking one.
    await expect(page.locator("#edge-cohort")).toHaveAttribute("data-cohort", "none");
    await expect(page.locator("#edge-cohort-text")).toContainText("carries no cohort");
    await expect(page.locator("#edge-isolate-cohort")).toHaveCount(0);

    await page.locator('[id^="edge-open-source-"]').first().click();
    await expect(page.locator("#source-version")).toContainText("v1");
    const selected = await page.evaluate(() => {
      const body = document.querySelector<HTMLTextAreaElement>("#source-body");
      return body ? body.value.slice(body.selectionStart, body.selectionEnd) : null;
    });
    expect(selected).toBe("desk lead approves every label run before mat");
    await page.locator("#return-to-connection").click();
    await expect(page.locator(".drawer")).toHaveCount(0);
    // The same selection, not just the same panel.
    await expect(page.locator("#edge-inspector")).toHaveAttribute("data-edge", wireId);
    await expect(page.locator("#edge-relation")).toContainText(`Annotation: ${kind}`);
  }

  // A plain close of the drawer does not leave a stale way back behind.
  await page.locator("#open-sources").click();
  await expect(page.locator("#return-to-connection")).toHaveCount(0);
  await page.keyboard.press("Escape");
});

/**
 * UX-04 acceptance on ONE edge: a route (work) arm isolates its cohort, opens the
 * source of a claim attached to the card it feeds, and returns to the same wire
 * with the cohort still isolated. Annotations carry no cohort by design (first
 * test); a route arm carries both a cohort and, once a claim is attached to the card
 * it reaches, a source.
 */
test("one route arm isolates its cohort, opens its source and returns to the same selection", async ({
  page,
}) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-ap-routed").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator("#pack-ap-routed").click();
  await expect(page.locator("#feasible-units")).toHaveText("8 released");
  await page.locator("#layer-work").click();

  // A claim with an anchored source, attached to the exception step the arm reaches.
  await page.locator('.react-flow__node[data-id="apr-apr-exception"]').dispatchEvent("click");
  await page.locator("#open-sources").click();
  await page.locator("#source-title").fill("Exception policy");
  await page.locator("#source-text").fill("The clerk holds every exception until the receipt is matched.");
  await page.locator("#save-source").click();
  await page.locator("#source-list button").first().click();
  await page.evaluate(() => {
    const body = document.querySelector<HTMLTextAreaElement>("#source-body");
    if (!body) throw new Error("no source body");
    body.focus();
    body.setSelectionRange(4, 49);
    body.dispatchEvent(new Event("select", { bubbles: true }));
  });
  await page.locator("#use-selection").click();
  await expect(page.locator("#locate-result")).toContainText("matched");
  await page.locator("#attach-claim").click();
  await expect(page.locator("#attach-note")).toContainText("Attached as");
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);

  const wireId = "apr-apr-flow-split-exception";
  await page.locator(`#select-${wireId}`).click();
  await expect(page.locator("#edge-cohort")).toHaveAttribute("data-cohort", "arm");
  await expect(page.locator("#edge-cohort-text")).toContainText("exception arm");
  await page.locator("#edge-isolate-cohort").click();
  await expect(page.locator("#route-case-set")).toContainText("EXC-2061");

  // The same edge now opens the claim's source at its span ...
  await page.locator('[id^="edge-open-source-"]').first().click();
  await expect(page.locator("#source-version")).toContainText("v1");
  const selected = await page.evaluate(() => {
    const body = document.querySelector<HTMLTextAreaElement>("#source-body");
    return body ? body.value.slice(body.selectionStart, body.selectionEnd) : null;
  });
  expect(selected).toBe("clerk holds every exception until the receipt");
  // ... and returns to the same wire, still showing the isolated cohort.
  await page.locator("#return-to-connection").click();
  await expect(page.locator(".drawer")).toHaveCount(0);
  await expect(page.locator("#edge-inspector")).toHaveAttribute("data-edge", wireId);
  await expect(page.locator("#edge-cohort")).toHaveAttribute("data-cohort", "arm");
  await expect(page.locator("#route-case-set")).toContainText("EXC-2061");
});
