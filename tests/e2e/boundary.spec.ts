import { expect, test, type Page } from "@playwright/test";
import { openAccounting, openSeed } from "./open";

/**
 * Handbook section 2 P1/P2: each correction is exercised through its normal
 * entry point, not only through a unit selector. These journeys are the
 * regression floor for the decision boundary.
 */

async function addPrivateSource(page: Page, title: string) {
  const state = await (await page.request.get("/api/state")).json();
  const created = await page.request.post(
    `/api/blueprints/${state.blueprint.id}/sources`,
    { data: { title, text: "A private timing note that must not be published.", share_scope: "private" } },
  );
  expect(created.ok()).toBeTruthy();
  return (await created.json()) as { id: string };
}

test("a Field Log refuses a day, an unknown unit and a foreign currency, then applies minutes", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-fieldlog").click();
  await expect(page.locator("#fieldlog-panel, .drawer").first()).toBeVisible();
  await page.locator("#log-node").selectOption("print");
  await page.locator("#log-input").selectOption("activeSeconds");
  await page.locator("#log-observation").fill("Observed one timed run.");
  await page.locator("#log-value").fill("2");

  // "2 days" is elapsed time, not occupied work.
  await page.locator("#log-unit").fill("days");
  await expect(page.locator("#log-conversion")).toContainText("elapsed");
  await expect(page.locator("#log-conversion")).toContainText("occupied work");

  // An unknown abbreviation names itself instead of becoming a number.
  await page.locator("#log-unit").fill("fortnights");
  await expect(page.locator("#log-conversion")).toContainText("fortnights");
  await expect(page.locator("#log-conversion")).toContainText("not a unit");

  // Minutes convert exactly: 2 minutes is 120 seconds.
  await page.locator("#log-unit").fill("minutes");
  await expect(page.locator("#log-conversion")).toContainText("120 seconds");

  await page.locator("#save-log").click();
  await expect(page.locator("#log-list li")).toHaveCount(1);
  await page.locator("#log-list li").first().getByRole("button", { name: "Use this input" }).click();
  await expect(page.locator("#input-preview")).toContainText("120 seconds");
  await page.locator("#apply-input").click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);
  await page.locator('[data-family="process"]').first().click();
  await expect(page.locator("#field-active-minutes")).toHaveValue("2");
});

test("a day-unit observation stays recorded but cannot be applied", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-fieldlog").click();
  await page.locator("#log-node").selectOption("print");
  await page.locator("#log-input").selectOption("activeSeconds");
  await page.locator("#log-observation").fill("Two days end to end.");
  await page.locator("#log-value").fill("2");
  await page.locator("#log-unit").fill("days");
  await page.locator("#save-log").click();
  await expect(page.locator("#log-list li")).toHaveCount(1);
  await page.locator("#log-list li").first().getByRole("button", { name: "Use this input" }).click();
  await expect(page.locator("#input-preview-reason")).toContainText("elapsed");
  await expect(page.locator("#apply-input")).toBeDisabled();
  // The observation is preserved as context, not deleted or converted.
  await expect(page.locator("#log-list li").first()).toContainText("2 days");
});

test("a private source withholds every number, and revoking permission returns them", async ({ page }) => {
  await openSeed(page);
  const source = await addPrivateSource(page, "Private note");
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.emulateMedia({ media: "print" });
  const sheet = page.locator("#print-sheet");
  await expect(sheet).toContainText("withheld");
  // The requested quantity used to escape beside the withheld headline.
  await expect(sheet).not.toContainText("6 compatible orders this week at");
  await expect(sheet).not.toContainText("CAD 48");

  // Mark the version shareable: the same page may now show the numbers.
  const shared = await page.request.patch(`/api/sources/${source.id}/share`, {
    data: { share_scope: "shareable" },
  });
  expect(shared.ok()).toBeTruthy();
  await page.emulateMedia({ media: "screen" });
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(sheet).toContainText("6 compatible orders this week at");
  await expect(sheet).toContainText("CAD 48");
});

test("a rejected fork leaves zero children behind", async ({ page }) => {
  await openAccounting(page);
  await page.locator("#open-ai").click();
  await page.locator("#deconstruct-topic").fill("Accounting");
  await page.locator("#run-deconstruct").click();
  await expect(page.locator("#deconstruct-steps")).toContainText("Reviewer sign-off");
  await page.route("**/api/branches/*/fork", (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ code: "revision_conflict", message: "The parent moved." }),
    }),
  );
  await page.locator("#accept-deconstruct").click();
  await expect(page.locator("#action-error")).toContainText("no child branch was created");
  await expect(page.locator("#branch-select option")).toHaveCount(1);
  await expect(page.locator("#feasible-units")).toHaveText("4 served");
});

test("an incomparable currency pair gets no dominance claim", async ({ page }) => {
  await openSeed(page);
  await page.locator("#fork-name").fill("USD fork");
  await page.locator("#fork-button").click();
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  await page.locator('[data-family="economics"]').first().click();
  await page.locator("#field-currency").selectOption("USD");
  await page.waitForTimeout(700);

  await page.locator("#compare-button").click();
  await expect(page.locator("#compare-warning")).toContainText("currencies differ");
  const verdict = page.locator("#dominance");
  await expect(verdict).toHaveAttribute("data-verdict", "undetermined");
  await expect(verdict).toContainText("No dominance claim");
});

test("a later clause is sent as evidence, not the file's opening characters", async ({ page }) => {
  await openSeed(page);
  const opening =
    "Opening context that is deliberately long so the critical clause sits far beyond the first two hundred characters. ".repeat(
      2,
    );
  const clause = "The supplier confirms stock only after the deposit clears. 🚚";
  await page.locator("#open-sources").click();
  await page.locator("#source-title").fill("Supplier note");
  await page.locator("#source-text").fill(opening + clause);
  await page.locator("#source-share").selectOption("shareable");
  await page.locator("#save-source").click();
  await page.locator("#source-list button").first().click();
  await expect(page.locator("#source-body")).toHaveValue(opening + clause);

  // Select the exact clause (emoji included) and bind it as a claim.
  await page.evaluate((needle) => {
    const body = document.querySelector<HTMLTextAreaElement>("#source-body");
    if (!body) throw new Error("no source body");
    const start = body.value.indexOf(needle);
    body.focus();
    body.setSelectionRange(start, start + needle.length);
    body.dispatchEvent(new Event("select", { bubbles: true }));
  }, clause);
  await page.locator("#use-selection").click();
  await expect(page.locator("#locate-result")).toContainText("matched");
  await page.locator("#attach-claim").click();
  await expect(page.locator("#attach-note")).toContainText("Attached as");
  await page.getByRole("button", { name: "Close" }).first().click();

  // The request carries the stored span, and the preview shows its offsets.
  await page.locator("#open-ai").click();
  const span = page.locator("#action-span");
  await expect(span).toContainText("Supplier note");
  const value = await span.locator("option").nth(1).getAttribute("value");
  await span.selectOption(value as string);
  await expect(page.locator("#action-span-detail")).toContainText("offsets");
  await expect(page.locator("#action-span-detail")).toContainText("offsets 230");
  await expect(page.locator("#action-span-detail")).toContainText("The supplier confirms stock");
  await page.locator("#deconstruct-topic").fill("Supplier");
  await page.locator("#run-deconstruct").click();
  await expect(page.locator("#deconstruct-sources")).toContainText("The supplier confirms stock");
  await expect(page.locator("#deconstruct-sources")).not.toContainText("Opening context");
});

test("a new workflow does not inherit the old workflow's numbers", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-ai").click();
  await page.locator("#deconstruct-topic").fill("Accounting");
  await page.locator("#run-deconstruct").click();
  await expect(page.locator("#deconstruct-steps")).toContainText("Capture packet");
  // The shelf card is not offered as the accounting intake by position.
  await expect(page.locator("#retain-intake")).toHaveValue("");
  await page.locator("#accept-deconstruct").click();
  await expect(page.locator("#action-accepted")).toContainText("child branch");
  // The shelf card keeps its own measured time; every new step is unknown.
  const shelf = page.getByRole("article", { name: /Process: Print labels/ });
  await expect(shelf).toContainText("12 min");
  const intake = page.getByRole("article", { name: /Process: Capture packet/ });
  await expect(intake).toContainText("active time unknown");
});

/**
 * Handbook section 2 (P1) and the acceptance matrix: "elapsed time and occupied
 * work require distinct fields". A calendar day now has a field of its own.
 */
test("a calendar day applies to elapsed time, not to occupied work", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-fieldlog").click();
  await expect(page.locator("#fieldlog-panel, .drawer").first()).toBeVisible();
  await page.locator("#log-node").selectOption("demand");
  await page.locator("#log-input").selectOption("elapsedDays");
  await page.locator("#log-observation").fill("Order placed Monday, released Wednesday.");
  await page.locator("#log-value").fill("2");
  await page.locator("#log-unit").fill("days");
  await expect(page.locator("#log-conversion")).toContainText("Stored as 2 days");
  await expect(page.locator("#log-conversion")).toContainText("not occupied work");

  await page.locator("#save-log").click();
  await page.locator("#log-list li").first().getByRole("button", { name: "Use this input" }).click();
  await expect(page.locator("#input-preview")).toContainText("2");
  await page.locator("#apply-input").click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);

  await page.locator('.react-flow__node[data-id="demand"]').click();
  await expect(page.locator("#field-elapsed-days")).toHaveValue("2");
  // The same observation cannot be applied to a step's occupied time.
  await page.locator("#open-fieldlog").click();
  await page.locator("#log-node").selectOption("print");
  await page.locator("#log-input").selectOption("activeSeconds");
  await page.locator("#log-value").fill("2");
  await page.locator("#log-unit").fill("days");
  await expect(page.locator("#log-conversion")).toContainText("elapsed time, not occupied work");
});

/**
 * Handbook 4 line 185 and 5 line 214: "traverse the dependency graph; permission
 * withdrawal must affect derived outputs ... an unknown parent blocks outward
 * release of that fact." The server computes the block set; until this round
 * nothing read it, so a private parent attached through the new route withheld
 * nothing from the document.
 *
 * The withdrawal is what this journey isolates: the source is created shareable,
 * the page shows its numbers, and only after the scope is withdrawn does the
 * dependency start blocking.
 */
test("a dependent fact blocked by a private parent is withheld from the page", async ({ page }) => {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  const blueprintId = state.blueprint.id;

  const source = await page.request.post(`/api/blueprints/${blueprintId}/sources`, {
    data: { title: "Shared timing note", text: "A shareable timing note.", share_scope: "shareable" },
  });
  expect(source.ok()).toBeTruthy();
  const sourceBody = (await source.json()) as { id: string };

  // Attach the dependency while the source is still shareable.
  const dependency = await page.request.post(`/api/blueprints/${blueprintId}/claim-dependencies`, {
    data: {
      child_kind: "calculation",
      child_id: "contribution",
      parent_kind: "source",
      parent_id: sourceBody.id,
      permission: "shareable",
    },
  });
  expect(dependency.ok()).toBeTruthy();

  const clean = await (await page.request.get(`/api/blueprints/${blueprintId}/outward-blockers`)).json();
  expect(clean.blocked).toEqual([]);
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  // Printing is the outward send: it rechecks and then composes.
  await page.evaluate(() => {
    window.print = () => undefined;
  });
  await page.locator("#print-card").click();
  await expect(page.locator("#print-sheet")).not.toContainText("withheld");

  // Withdraw it: the same attachment must now block, without a new row.
  const revoked = await page.request.patch(`/api/sources/${sourceBody.id}/share`, {
    data: { share_scope: "private" },
  });
  expect(revoked.ok()).toBeTruthy();
  const blockers = await (
    await page.request.get(`/api/blueprints/${blueprintId}/outward-blockers`)
  ).json();
  expect(blockers.blocked).toContain("calculation:contribution");

  const recheck = page.waitForResponse(
    (response) => response.url().includes("outward-blockers") && response.request().method() === "GET",
  );
  await page.locator("#print-card").click();
  await recheck;
  await expect(page.locator("#print-sheet")).toContainText("withheld");
  await expect(page.locator("#print-sheet")).not.toContainText("CAD 72");
});
