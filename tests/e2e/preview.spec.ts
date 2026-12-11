import { expect, test } from "@playwright/test";
import { openAccounting, openSeed } from "./open";

/**
 * T14/T15: a preview names its origin, accepts only through a child branch,
 * and the older revision cannot be applied silently.
 */
test("a Deconstruct preview becomes a child, then Challenge and Re-Wire stay bounded", async ({ page }) => {
  await openAccounting(page);
  await page.locator("#open-ai").click();
  await expect(page.locator("#action-panel")).toBeVisible();

  await page.locator("#deconstruct-topic").fill("Accounting");
  await page.locator("#run-deconstruct").click();
  await expect(page.locator("#action-origin")).toHaveText("fixture");
  await expect(page.locator("#deconstruct-steps")).toContainText("Reviewer sign-off");
  await page.locator("#accept-deconstruct").click();
  await expect(page.locator("#action-accepted")).toContainText("child branch");
  await expect(page.locator("#action-accepted")).toContainText("new step(s)");
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  await expect(page.locator("#save-state")).toHaveText("Saved");
  // T14: the accepted draft is a real three-step route, not renamed cards.
  await expect(page.getByRole("article", { name: /Process:/ })).toHaveCount(3);
  await expect(page.getByRole("article", { name: /Process: Reviewer sign-off/ })).toHaveCount(1);

  await page.locator("#action-challenge").click();
  await page.locator("#run-challenge").click();
  await expect(page.locator("#challenge-question")).toContainText(/when did the final file/i);
  await page.locator("#accept-challenge").click();
  await expect(page.locator("#action-accepted")).toContainText("child branch");
  await expect(page.locator("#action-accepted")).toContainText("Kept question");
  await expect(page.locator("#branch-select option")).toHaveCount(3);
  // T15: the question is a card wired to the challenged process.
  await expect(page.getByRole("article", { name: /ACTION: Open question/i })).toHaveCount(1);

  await page.locator("#action-rewire").click();
  await page.locator("#run-rewire").click();
  await expect(page.locator("#rewire-preview")).toContainText("Reviewer check");
  await expect(page.locator("#rewire-preview")).toContainText("insert");
  // Handbook 6.4: the change names one of the six operators, and the preview
  // shows the countercase that operator owes.
  await expect(page.locator("#rewire-operator")).toContainText("Standardize an artifact");
  await expect(page.locator("#rewire-countercase")).toContainText(
    "A legitimate atypical case is rejected or misclassified",
  );
  // The named parts of the operation, not just a label.
  await expect(page.locator("#rewire-change")).toContainText("Before");
  await expect(page.locator("#rewire-change")).toContainText("Scoping begins on an unstructured request");
  await expect(page.locator("#rewire-change")).toContainText("Rollback");
  await expect(page.locator("#rewire-change")).toContainText("Remove the inserted step");
  await page.locator("#apply-rewire-action").click();
  await expect(page.locator("#action-accepted")).toContainText("child branch");
  await expect(page.locator("#branch-select option")).toHaveCount(4);
  await expect(page.locator("#save-state")).toHaveText("Saved");
});

test("a preview from an older revision cannot be applied after an edit", async ({ page }) => {
  await openAccounting(page);
  await page.locator("#open-ai").click();
  await page.locator("#deconstruct-topic").fill("Accounting");
  await page.locator("#run-deconstruct").click();
  await expect(page.locator("#deconstruct-steps")).toContainText("Reviewer sign-off");

  // Move the branch forward after the preview was captured.
  await page.locator("#orders-slider").focus();
  await page.locator("#orders-slider").press("ArrowRight");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.locator("#accept-deconstruct").click();
  await expect(page.locator("#action-error")).toContainText("captured at revision");
  await expect(page.locator("#branch-select option")).toHaveCount(1);
});

test("a preview from another branch is refused even at the same revision", async ({ page }) => {
  await openSeed(page);
  await page.locator("#fork-name").fill("Sibling");
  await page.locator("#fork-button").click();
  await expect(page.locator("#branch-select option")).toHaveCount(2);

  await page.locator("#open-ai").click();
  await page.locator("#deconstruct-topic").fill("Accounting");
  await page.locator("#run-deconstruct").click();
  await expect(page.locator("#action-origin")).toHaveText("fixture");

  const baseline = await page.locator("#branch-select option").first().getAttribute("value");
  if (!baseline) throw new Error("no baseline");
  await page.selectOption("#branch-select", baseline);
  await expect(page.locator(".branchbar")).toContainText("baseline");

  await page.locator("#accept-deconstruct").click();
  await expect(page.locator("#action-error")).toContainText("belongs to another branch");
});

test("only a shareable excerpt is previewed and sent", async ({ page }) => {
  await openSeed(page);
  const longText = "Buyer approval is required before printing. ".repeat(6);
  await page.locator("#open-sources").click();
  await page.locator("#source-title").fill("Context note");
  await page.locator("#source-text").fill(longText);
  await page.locator("#source-share").selectOption("shareable");
  await page.locator("#save-source").click();
  await expect(page.locator("#source-list li")).toHaveCount(1);
  await page.getByRole("button", { name: "Close" }).click();

  await page.locator("#open-ai").click();
  await page.selectOption("#action-source", { label: "Context note" });
  await page.locator("#include-context").check();
  const preview = page.locator("#action-context-preview");
  await expect(preview).toContainText("Buyer approval is required");
  const previewText = (await preview.textContent()) ?? "";
  expect(previewText.endsWith("…")).toBe(true);
  expect(Array.from(previewText).length).toBe(201);
  await page.locator("#deconstruct-topic").fill("Accounting");
  await page.locator("#run-deconstruct").click();
  await expect(page.locator("#action-origin")).toHaveText("fixture");
  await expect(page.locator("#deconstruct-preview")).toContainText("Client");
  // T14: sourced and synthetic facts are distinguished, and the excerpt lands
  // as its own evidence card when the draft is accepted.
  await expect(page.locator("#deconstruct-sources")).toContainText("sourced");
  await page.locator("#accept-deconstruct").click();
  await expect(page.locator("#action-accepted")).toContainText("sourced excerpt");
  // Shelf -> accounting is a new workflow: the shelf card stays untouched and
  // each accounting step arrives as a new card with unknown numbers.
  await expect(page.getByRole("article", { name: /Process:/ })).toHaveCount(4);
  await expect(page.getByRole("article", { name: /Evidence:/ })).toHaveCount(2);
});

test("a running preview can be cancelled without a branch write", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-ai").click();
  await page.route("**/api/deconstruct", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    try {
      await route.continue();
    } catch {
      // The client aborted; the delayed route has nothing left to fulfil.
    }
  });
  await page.locator("#deconstruct-topic").fill("Accounting");
  await page.locator("#run-deconstruct").click();
  await expect(page.locator("#cancel-action")).toBeVisible();
  await page.locator("#cancel-action").click();
  await expect(page.locator("#action-error")).toContainText("cancelled");
  await expect(page.locator("#action-origin")).toHaveCount(0);
  await expect(page.locator("#branch-select option")).toHaveCount(1);
});
