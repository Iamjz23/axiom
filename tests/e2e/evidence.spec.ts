import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * T07: a source version and its exact quote, an observation that changes a
 * number only after an explicit preview, and a review status that changes no
 * number. The almost-identical quote is checked against the same route the
 * model would use.
 */
test("an exact quote, a logged observation, and review status that moves no money", async ({ page }) => {
  await openSeed(page);

  await page.locator("#open-sources").click();
  await page.locator("#source-title").fill("Estimator profile");
  const sourceText =
    "Buyer approval is required before printing.\nPacking follows the approved proof.\nBuyer approval is required before printing.";
  await page.locator("#source-text").fill(sourceText);
  await page.locator("#save-source").click();
  await expect(page.locator("#source-list li")).toHaveCount(1);
  await page.locator("#source-list button").first().click();

  const body = page.locator("#source-body");
  await expect(body).toHaveValue(/Packing follows/);
  await body.evaluate((element, needle) => {
    const area = element as HTMLTextAreaElement;
    const start = area.value.indexOf(needle as string);
    area.focus();
    area.setSelectionRange(start, start + (needle as string).length);
  }, "Packing follows the approved proof.");
  await page.locator("#use-selection").click();
  await expect(page.locator("#locate-result")).toContainText("matched");
  await expect(page.locator("#locate-result mark")).toHaveText("Packing follows the approved proof.");

  // The server refuses an almost-identical quote; the UI only sends what the
  // person selected, so this is checked at the same boundary the model uses.
  const state = await (await page.request.get("/api/state")).json();
  const sourceId = state.sources[0].id as string;
  const nearly = await page.request.post(`/api/sources/${sourceId}/locate`, {
    data: { start: 0, end: sourceText.length, quote: `${sourceText.slice(0, 42)}!` },
  });
  expect((await nearly.json()).status).toBe("missing");

  await page.getByRole("button", { name: "Close" }).click();

  await page.locator("#open-fieldlog").click();
  await page.locator("#log-observation").fill("Timed run: printing took five minutes.");
  await page.locator("#log-scope").fill("one timed run");
  await page.locator("#log-node").selectOption("print");
  await page.locator("#log-input").selectOption("activeSeconds");
  await page.locator("#log-value").fill("300");
  await page.locator("#log-unit").fill("seconds");
  await page.locator("#log-verdict").selectOption("contradicted");
  await page.locator("#save-log").click();
  await expect(page.locator("#log-list li")).toHaveCount(1);

  await page.locator('#log-list button:has-text("Use this input")').click();
  await expect(page.locator("#input-preview")).toContainText("720");
  await expect(page.locator("#input-preview")).toContainText("300");
  await page.locator("#apply-input").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.locator("#contribution")).toHaveText("CAD 103.5");

  // Review status is not an input: the number does not move, the badge does.
  await page.getByRole("article", { name: /Evidence: Proof approval/ }).click();
  await page.locator("#review-supported").click();
  await expect(page.locator("#contribution")).toHaveText("CAD 103.5");
  await expect(
    page.locator('.react-flow__node[data-id="proof-evidence"] .badge'),
  ).toHaveText("supported");

  // The observation is still there after the review change.
  await page.locator("#open-fieldlog").click();
  await expect(page.locator("#log-list li")).toHaveCount(1);

  // A private observation blocks derived figures from the external document.
  await page.getByRole("button", { name: "Close" }).click();
  await page.locator("#open-export").click();
  await expect(page.locator("#export-preview")).toContainText("withheld");
  await expect(page.locator("#export-preview")).toContainText("private source");
  await page.getByRole("button", { name: "Close" }).click();

  // The same private observation still withholds figures on a forked child.
  await page.locator("#fork-name").fill("Privacy child");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await page.locator("#open-export").click();
  await expect(page.locator("#export-preview")).toContainText("withheld");
  await page.getByRole("button", { name: "Close" }).click();
});
