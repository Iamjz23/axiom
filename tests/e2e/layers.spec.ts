import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * W5b: the reading layers state the same graph three ways. Work names the cases
 * on each arm, Decision names the authority and the missing approval, Money
 * keeps projection and receipt apart, and an annotation stays an annotation.
 */
test("the routed AP week reads as work, decision and money without changing the route", async ({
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

  // The routed strip states the model boundary beside its result.
  await expect(page.locator("#model-boundary")).toContainText("not elapsed calendar time");
  await expect(page.locator("#model-boundary")).toContainText("not a promise about turnaround");

  // Work: the split's exception arm carries two cases; its button opens the
  // contributing set and the authorized aggregate.
  await page.locator("#layer-work").click();
  await expect(page.locator("#layer-work")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#route-count-apr-apr-flow-split-standard")).toContainText("8 cases");
  await page.locator("#route-count-apr-apr-flow-split-exception").click();
  await expect(page.locator("#route-case-set")).toContainText("EXC-2061");
  await expect(page.locator("#route-case-set")).toContainText("held");
  await expect(page.locator("#route-authorized")).toContainText("8 released");
  await expect(page.locator("#route-authorized")).toContainText("2 held");
  await page.locator("#route-case-close").click();

  // Decision: authority, observed date and missing approval on the selected wire.
  await page.locator("#layer-decision").click();
  await expect(page.locator("#layer-decision")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#select-apr-apr-flow-split-exception").click();
  await expect(page.locator("#edge-layer-contract")).toContainText("Decision layer");
  await expect(page.locator("#edge-authority")).toContainText("Release policy");
  await expect(page.locator("#edge-observed-decision")).toContainText("2026-12-04");
  await expect(page.locator("#edge-missing-approval")).toContainText("authorized_release");
  await expect(page.locator("#edge-missing-approval")).toContainText("unknown");
  await expect(
    page.locator('[data-edge-label="apr-apr-flow-split-exception"]'),
  ).toContainText("authority:");

  // Money: payer → offer → invoice → receipt, with projection and cash apart.
  await page.locator("#layer-money").click();
  await expect(page.locator("#layer-money")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#money-layer")).toBeVisible();
  await expect(page.locator("#money-payer")).toContainText("AP clerk");
  await expect(page.locator("#money-offer")).toContainText("No offer is recorded");
  await expect(page.locator("#money-invoice")).toContainText("Not modeled");
  await expect(page.locator("#money-receipt")).toContainText("No cash receipt");
  await expect(page.locator("#money-projected")).toHaveText("unknown");
  await expect(page.locator("#money-observed")).toHaveText("not recorded");
  await expect(page.locator("#edge-layer-contract")).toContainText("Money layer");
  await expect(page.locator("#edge-money-projected")).toContainText("unknown");
  await expect(page.locator("#edge-money-observed")).toContainText("not recorded");
});

test("an annotation keeps its own label and pattern, and edits without changing the route", async ({
  page,
}) => {
  await openSeed(page);

  const addAnnotation = async (label: "material" | "decision") => {
    await page.selectOption("#connect-source", "demand");
    await page.selectOption("#connect-relation", "context");
    await expect(page.locator("#connect-context-label")).toBeVisible();
    await page.selectOption("#connect-context-label", label);
    await page.selectOption("#connect-target", "print");
    await page.locator("#connect-button").click();
  };
  await addAnnotation("material");
  await addAnnotation("decision");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  const materialLabel = page.locator('[data-edge-label="wire-context-demand-print-material"]');
  const decisionLabel = page.locator('[data-edge-label="wire-context-demand-print-decision"]');
  await expect(materialLabel).toContainText("annotation: material");
  await expect(decisionLabel).toContainText("annotation: decision");
  await expect(page.locator(".react-flow__edge.edge-annotation--material")).toHaveCount(1);
  await expect(page.locator(".react-flow__edge.edge-annotation--decision")).toHaveCount(1);

  const dash = (edgeClass: string) =>
    page.locator(`.react-flow__edge.${edgeClass} path.react-flow__edge-path`).first().evaluate(
      (path) => getComputedStyle(path as SVGPathElement).strokeDasharray,
    );
  const materialDash = await dash("edge-annotation--material");
  const decisionDash = await dash("edge-annotation--decision");
  expect(materialDash).toBeTruthy();
  expect(decisionDash).toBeTruthy();
  expect(materialDash).not.toBe(decisionDash);

  // The inspector edits the annotation kind; the wire id and the route stay put.
  await page.locator("#select-wire-context-demand-print-material").click();
  await expect(page.locator("#edge-arithmetic")).toContainText("Annotation only");
  await expect(page.locator("#edge-layer-contract")).toContainText("Annotation: material");
  await page.selectOption("#edge-context-label", "money");
  await expect(page.locator('[data-edge-label="wire-context-demand-print-material"]')).toContainText(
    "annotation: money",
  );
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator('[data-edge-label="wire-context-demand-print-material"]')).toContainText(
    "annotation: money",
  );

  // The layer changes the contract the inspector states, not the graph.
  await page.locator("#select-flow-demand-print").click();
  await page.locator("#layer-work").click();
  await expect(page.locator("#edge-layer-contract")).toContainText("Work layer");
  await page.locator("#layer-decision").click();
  await expect(page.locator("#edge-layer-contract")).toContainText("Decision layer");
  await page.locator("#layer-money").click();
  await expect(page.locator("#edge-layer-contract")).toContainText("Money layer");
  await expect(page.locator("#save-state")).toHaveText("Saved");
});
