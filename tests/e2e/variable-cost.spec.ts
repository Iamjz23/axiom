import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook M1.1, normal entry point: "Exercise UI -> save -> reload -> fork ->
 * freeze -> export. Known 25-cent fee at 6 units lowers the existing 7200 cents
 * to 7050. Explicit zero gives 7200, explicitly unknown suppresses contribution
 * and break-even, and all three retain six served units."
 *
 * The reference case is the six-order shop: CAD 72 of contribution before any
 * per-unit charge, six units served whatever the charge basis says.
 */
test("a per-unit cost keeps its intent through save, reload and the export", async ({ page }) => {
  await openSeed(page);
  await expect(page.locator("#contribution")).toHaveText("CAD 72");

  const score = page.getByRole("article", { name: /Economics: Shop contribution/ });
  await score.click();
  await expect(page.locator("#field-variable-basis")).toHaveValue("excluded");

  // Explicitly unknown: the money is withheld, the throughput is not.
  await page.locator("#field-variable-basis").selectOption("unknown");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#contribution")).toHaveText("unknown");
  await expect(page.locator("#feasible-units")).toHaveText("6 served");

  // The export names the missing charge instead of printing a number.
  await page.locator("#open-export").click();
  await page.locator("#doc-pilot").click();
  await expect(page.locator("#export-preview")).toContainText("per-unit charge is unknown");
  await page.keyboard.press("Escape");
  await expect(page.locator("#export-panel")).toBeHidden();

  // Reload restores the same record and the same intent.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#feasible-units")).toHaveText("6 served");
  await expect(page.locator("#contribution")).toHaveText("unknown");
  await score.click();
  await expect(page.locator("#field-variable-basis")).toHaveValue("unknown");

  // A known 25 cents charges once per served unit: 7200 - 6 x 25 = 7050.
  await page.locator("#field-variable-basis").selectOption("known");
  await page.locator("#field-variable-cents").fill("0.25");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#contribution")).toHaveText("CAD 70.5");
  await expect(page.locator("#feasible-units")).toHaveText("6 served");
  await expect(score).toContainText("CAD 0.25 / order variable");

  // And the export states the charge it actually used.
  await page.locator("#open-export").click();
  await page.locator("#doc-pilot").click();
  await expect(page.locator("#export-preview")).toContainText(
    "The per-unit charge is CAD 0.25 per served order",
  );
});

/**
 * Drift D-03: the journey above stops at reload and export. The handbook oracle
 * runs on: "Exercise UI -> save -> reload -> fork -> freeze -> export. Known
 * 25-cent fee at 6 units lowers the existing 7200 cents to 7050. Explicit zero
 * gives 7200 ... and all three retain six served units."
 *
 * Here the zero is TYPED into the editor (not left as a default), survives a
 * reload and a fork, and the frozen run records both intents.
 */
test("an explicit zero entered in the editor survives reload and fork, and freezes beside a 25-cent fork", async ({
  page,
}) => {
  await openSeed(page);
  await expect(page.locator("#contribution")).toHaveText("CAD 72");

  const score = page.getByRole("article", { name: /Economics: Shop contribution/ });
  await score.click();
  await page.locator("#field-variable-basis").selectOption("known");
  // A real charge first, then an explicit zero typed over it.
  await page.locator("#field-variable-cents").fill("0.25");
  await expect(page.locator("#contribution")).toHaveText("CAD 70.5");
  await page.locator("#field-variable-cents").fill("0");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  // Zero is a known amount, not a blank: the 7200 cents stay and six are served.
  await expect(page.locator("#field-variable-cents")).toHaveValue("0");
  await expect(page.locator("#contribution")).toHaveText("CAD 72");
  await expect(page.locator("#feasible-units")).toHaveText("6 served");

  // Reload: the zero is still a zero, not a null that withholds the money.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#contribution")).toHaveText("CAD 72");
  await score.click();
  await expect(page.locator("#field-variable-basis")).toHaveValue("known");
  await expect(page.locator("#field-variable-cents")).toHaveValue("0");

  // Fork: the child inherits the explicit zero, then charges 25 cents.
  await page.locator("#fork-name").fill("Fee fork");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#contribution")).toHaveText("CAD 72");
  await score.click();
  await expect(page.locator("#field-variable-basis")).toHaveValue("known");
  await expect(page.locator("#field-variable-cents")).toHaveValue("0");
  await page.locator("#field-variable-cents").fill("0.25");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#contribution")).toHaveText("CAD 70.5");
  await expect(page.locator("#feasible-units")).toHaveText("6 served");

  // Freeze: 7200 against 7050, six served on both sides.
  await page.locator("#compare-button").click();
  await expect(page.locator("#compare-panel")).toBeVisible();
  const contribution = page.locator('[data-row="Weekly contribution"]');
  await expect(contribution).toContainText("CAD 72");
  await expect(contribution).toContainText("CAD 70.5");
  const served = page.locator('[data-row="Served units"] td');
  await expect(served.nth(0)).toHaveText("6");
  await expect(served.nth(1)).toHaveText("6");
  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#decision-run")).toContainText("Frozen run");
  await expect(page.locator("#decision-run-error")).toHaveCount(0);

  // The recorded run keeps both intents: an explicit zero is 0, never null.
  const runs = await page.evaluate(async () => {
    const state = await (await fetch("/api/state")).json();
    const response = await fetch(`/api/blueprints/${state.blueprint.id}/decision-runs`);
    return (await response.json()).items;
  });
  expect(runs).toHaveLength(1);
  const rowOf = (label: string) =>
    runs[0].output.rows.find((row: { label: string }) => row.label === label);
  expect(rowOf("Served units")).toMatchObject({ left: "6", right: "6" });
  expect(rowOf("Weekly contribution")).toMatchObject({ left: "CAD 72", right: "CAD 70.5" });
  const economics = (snapshot: { nodes: Array<{ id: string; data: Record<string, unknown> }> }) =>
    snapshot.nodes.find((node) => node.id === "score")!.data;
  expect(economics(runs[0].baseline_snapshot)).toMatchObject({
    variableBasis: "known",
    variableCentsPerUnit: 0,
  });
  expect(economics(runs[0].candidate_snapshot)).toMatchObject({
    variableBasis: "known",
    variableCentsPerUnit: 25,
  });

  // Export: the document states the charge the frozen candidate used.
  await page.getByRole("button", { name: "Close" }).click();
  await page.locator("#open-export").click();
  await page.locator("#doc-pilot").click();
  await expect(page.locator("#export-preview")).toContainText(
    "The per-unit charge is CAD 0.25 per served order",
  );
});
