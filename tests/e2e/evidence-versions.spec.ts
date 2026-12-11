import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook section 9, "Evidence trace": "Same sentence twice; emoji before it;
 * new version... Exact historical locator reopens." A claim is anchored to one
 * immutable version at exact offsets, and a later version of the same source
 * must not move it.
 */
test("a claim reopens the exact version and offsets it was anchored to", async ({ page }) => {
  await openSeed(page);
  const sentence = "The supplier confirms stock only after the deposit clears. 🚚";
  const v1 = `Opening context. ${sentence} Closing note, and the sentence again: ${sentence}`;

  await page.locator("#open-sources").click();
  await page.locator("#source-title").fill("Supplier note");
  await page.locator("#source-text").fill(v1);
  await page.locator("#source-share").selectOption("shareable");
  await page.locator("#save-source").click();
  await page.locator("#source-list button").first().click();
  await expect(page.locator("#source-version")).toContainText("v1");

  // Anchor the claim to the *second* occurrence, so a first-match locator would
  // reopen the wrong characters.
  const second = v1.lastIndexOf(sentence);
  await page.evaluate(({ start, length }) => {
    const body = document.querySelector<HTMLTextAreaElement>("#source-body");
    if (!body) throw new Error("no source body");
    body.focus();
    body.setSelectionRange(start, start + length);
    body.dispatchEvent(new Event("select", { bubbles: true }));
  }, { start: second, length: sentence.length });
  await page.locator("#use-selection").click();
  await expect(page.locator("#locate-result")).toContainText("matched");
  await page.locator("#attach-claim").click();
  await expect(page.locator("#attach-note")).toContainText("Attached as");

  // A second version of the same source, with different text.
  await page.locator("#new-version-source").click();
  await page.locator("#source-text").fill("A later note that says something else entirely.");
  await page.locator("#save-source").click();
  await expect(page.locator("#source-list li")).toHaveCount(2);
  // Escape closes the drawer through its focus trap; a named "Close" button is
  // ambiguous once the reader renders its own.
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);

  // Reopen from the claim: the v1 text and the recorded offsets come back.
  // The claim's own card, not the seed's unanchored proof card.
  await page
    .locator('[data-family="evidence"]')
    .filter({ hasText: "Supplier note" })
    .first()
    .click();
  await page.locator("#open-claim-source").click();
  await expect(page.locator("#source-version")).toContainText("v1");
  await expect(page.locator("#source-version")).toContainText("not the latest");
  await expect(page.locator("#source-body")).toHaveValue(v1);
  await expect(page.locator("#source-body")).not.toHaveValue(/later note/);
  // The recorded offsets are code points; a textarea selects UTF-16 units. What
  // matters is that the reopened characters are exactly the quoted sentence.
  const selected = await page.evaluate(() => {
    const body = document.querySelector<HTMLTextAreaElement>("#source-body");
    return body ? body.value.slice(body.selectionStart, body.selectionEnd) : null;
  });
  expect(selected).toBe(sentence);
  const startPoint = await page.evaluate(() => {
    const body = document.querySelector<HTMLTextAreaElement>("#source-body");
    return body ? Array.from(body.value.slice(0, body.selectionStart)).length : -1;
  });
  // `second` is a UTF-16 index; the anchor is stored in code points.
  expect(startPoint).toBe(Array.from(v1.slice(0, second)).length);
});
