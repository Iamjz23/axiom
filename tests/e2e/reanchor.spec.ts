import { expect, test, type Page } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook M1.3: a freeze is refused when the evidence moved, and the user must see
 * recompute/reconfirm. A card anchored to version 1 of a source that has since gained
 * version 2 cannot be frozen as verified; the Compare panel offers to re-anchor the card to
 * the current version (re-locating its quote there), and says so when the quote is gone.
 */
const SENTENCE = "The supplier confirms stock only after the deposit clears.";
const V1 = `Opening context. ${SENTENCE} Closing note.`;

async function forkWithClaim(page: Page): Promise<void> {
  await openSeed(page);
  await page.locator("#fork-name").fill("Faster print");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.locator("#open-sources").click();
  await page.locator("#source-title").fill("Supplier note");
  await page.locator("#source-text").fill(V1);
  await page.locator("#save-source").click();
  await page.locator("#source-list button").first().click();
  const start = V1.indexOf(SENTENCE);
  await page.evaluate(
    ({ from, length }) => {
      const body = document.querySelector<HTMLTextAreaElement>("#source-body");
      if (!body) throw new Error("no source body");
      body.focus();
      body.setSelectionRange(from, from + length);
      body.dispatchEvent(new Event("select", { bubbles: true }));
    },
    { from: start, length: SENTENCE.length },
  );
  await page.locator("#use-selection").click();
  await expect(page.locator("#locate-result")).toContainText("matched");
  await page.locator("#attach-claim").click();
  await expect(page.locator("#attach-note")).toContainText("Attached as");
}

async function newVersion(page: Page, text: string): Promise<void> {
  await page.locator("#new-version-source").click();
  await page.locator("#source-text").fill(text);
  await page.locator("#save-source").click();
  await expect(page.locator("#source-list li")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);
  await expect(page.locator("#save-state")).toHaveText("Saved");
}

async function openCompare(page: Page): Promise<void> {
  await page.locator("#compare-button").click();
  await expect(page.locator("#compare-panel")).toBeVisible();
  await expect(page.locator("#sweep-summary")).toBeVisible();
}

test("a source edited after the claim refuses the freeze, re-anchors, then freezes verified", async ({ page }) => {
  await forkWithClaim(page);
  await newVersion(page, `A preface that moves everything. ${SENTENCE} A new closing paragraph.`);
  await openCompare(page);

  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#compare-recomputed")).toContainText("newer version");
  await expect(page.locator("#decision-run-error")).toContainText("evidence changed");
  await expect(page.locator("#decision-run")).toHaveCount(0);
  const card = page.locator("#stale-evidence [data-stale-card]");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("version 1");
  await expect(card).toContainText("version 2 is current");

  // Freezing again without re-anchoring is still refused: nothing was rebound silently.
  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#stale-evidence [data-stale-card]")).toHaveCount(1);
  await expect(page.locator("#decision-run")).toHaveCount(0);

  await card.getByRole("button", { name: "Re-anchor to current version" }).click();
  await expect(page.locator("[data-reanchor-note]")).toContainText("Re-anchored to version 2");
  await expect(page.locator("#stale-evidence [data-stale-card]")).toHaveCount(0);
  await expect(page.locator("#sweep-summary")).toBeVisible();

  await expect(page.locator("#freeze-comparison")).toBeEnabled();
  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#decision-run")).toContainText(/verified by local replay/);

  const runs = await page.evaluate(async () => {
    const stored = localStorage.getItem("axiom:blueprint");
    const response = await fetch(`/api/blueprints/${stored}/decision-runs`);
    return (await response.json()).items;
  });
  expect(runs).toHaveLength(1);
  expect(runs[0].verification_status).toBe("verified");
  const cards = (runs[0].evidence_manifest as Array<Record<string, unknown>>).filter(
    (entry) => entry.kind === "evidence_card",
  );
  expect(cards.map((entry) => entry.source_version)).toContain(2);
});

test("when the quote is gone from the new version the card stays stale and says so", async ({ page }) => {
  await forkWithClaim(page);
  await newVersion(page, "A later note that says something else entirely.");
  await openCompare(page);

  await page.locator("#freeze-comparison").click();
  const card = page.locator("#stale-evidence [data-stale-card]");
  await expect(card).toHaveCount(1);
  await card.getByRole("button", { name: "Re-anchor to current version" }).click();
  await expect(page.locator("[data-reanchor-note]")).toContainText("not in version 2");
  await expect(page.locator("#stale-evidence [data-stale-card]")).toHaveCount(1);

  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#decision-run")).toHaveCount(0);
  await expect(page.locator("#stale-evidence [data-stale-card]")).toHaveCount(1);
});

test("a quote that occurs twice in the new version is not guessed: the user chooses", async ({ page }) => {
  await forkWithClaim(page);
  await newVersion(page, `Note: ${SENTENCE} ${"filler ".repeat(40)}Intro. ${SENTENCE} Tail.`);
  await openCompare(page);

  await page.locator("#freeze-comparison").click();
  const card = page.locator("#stale-evidence [data-stale-card]");
  await expect(card).toHaveCount(1);
  await card.getByRole("button", { name: "Re-anchor to current version" }).click();
  await expect(page.locator("[data-reanchor-note]")).toContainText("appears 2 times");
  await expect(page.locator("[data-reanchor-note]")).toContainText("choose");
  // Nothing was re-bound yet.
  await expect(page.locator("#stale-evidence [data-stale-card]")).toHaveCount(1);
  const choices = page.locator("[data-reanchor-choices] li");
  await expect(choices).toHaveCount(2);
  await expect(choices.nth(0)).toContainText("Note:");
  await expect(choices.nth(1)).toContainText("Intro.");

  await choices.nth(1).getByRole("button", { name: "Use occurrence 2" }).click();
  await expect(page.locator("[data-reanchor-note]")).toContainText("Re-anchored to version 2");
  await expect(page.locator("#stale-evidence [data-stale-card]")).toHaveCount(0);
});

test("re-anchoring one card leaves the button on the other cards of the same stale source", async ({ page }) => {
  await forkWithClaim(page);
  const second = "Closing note.";
  const start = V1.indexOf(second);
  // The first claim left its own evidence card selected; attach the second to a model card.
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);
  await page.locator('.react-flow__node[data-id="demand"]').click();
  await page.locator("#open-sources").click();
  await page.locator("#source-list button").first().click();
  await expect(page.locator("#source-body")).toBeVisible();
  await page.evaluate(
    ({ from, length }) => {
      const body = document.querySelector<HTMLTextAreaElement>("#source-body");
      if (!body) throw new Error("no source body");
      body.focus();
      body.setSelectionRange(from, from + length);
      body.dispatchEvent(new Event("select", { bubbles: true }));
    },
    { from: start, length: second.length },
  );
  await page.locator("#use-selection").click();
  await expect(page.locator("#locate-result")).toContainText("matched");
  await page.locator("#attach-claim").click();
  await expect(page.locator("#attach-note")).toContainText("Attached as");
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator("#open-sources").click();
  await page.locator("#source-list button").first().click();
  await newVersion(page, `A preface that moves everything. ${SENTENCE} ${second} A new closing paragraph.`);
  await openCompare(page);

  await page.locator("#freeze-comparison").click();
  const cards = page.locator("#stale-evidence [data-stale-card]");
  await expect(cards).toHaveCount(2);
  await cards.first().getByRole("button", { name: "Re-anchor to current version" }).click();
  await expect(page.locator("[data-reanchor-note]")).toHaveCount(1);
  // The second card is still bound to version 1 and still offers its button.
  await expect(cards).toHaveCount(1);
  await cards.first().getByRole("button", { name: "Re-anchor to current version" }).click();
  await expect(page.locator("[data-reanchor-note]")).toHaveCount(2);
  await expect(cards).toHaveCount(0);
});
