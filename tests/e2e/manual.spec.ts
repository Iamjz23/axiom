import { expect, test } from "@playwright/test";
import { preparePrint } from "./open";
import { openAccounting, openSeed } from "./open";

/**
 * T12: the manual edition — source, observation, a drill, a printable card and
 * a reload — with no provider key and no network generation anywhere.
 */
test("the accounting case survives a full manual session and a reload", async ({ page }) => {
  await openAccounting(page);
  await expect(page.locator("#pool-table")).toContainText("reviewer");
  await expect(page.locator('[data-pool="reviewer"]')).toContainText("72 / 120 min");

  await page.locator("#open-sources").click();
  await page.locator("#source-title").fill("Accounting packet sample");
  await page
    .locator("#source-text")
    .fill("Of four packets, two were complete on first pass and three were accepted by cutoff.");
  await page.locator("#save-source").click();
  await expect(page.locator("#source-list li")).toHaveCount(4);
  await page.getByRole("button", { name: "Close" }).click();

  await page.locator("#open-fieldlog").click();
  await page.locator("#log-observation").fill("A signed schedule arrived after the first check.");
  await page.locator("#log-scope").fill("one rescue");
  await page.locator("#log-role").fill("shop owner");
  await page.locator("#log-question").fill("q-cutoff");
  await page.locator("#log-node").selectOption("review");
  await page.locator("#log-input").selectOption("activeSeconds");
  await page.locator("#log-value").fill("900");
  await page.locator("#log-unit").fill("seconds");
  await page.locator("#log-numerator").fill("2");
  await page.locator("#log-denominator").fill("4");
  await page.locator("#save-log").click();
  await expect(page.locator("#log-list li")).toHaveCount(1);
  await page.getByRole("button", { name: "Close" }).click();

  await page.locator("#open-drill").click();
  // The desk clerk and reviewer now draw on separate pools; 120 reviewer
  // minutes allow six 18-minute sign-offs, and the reviewer binds.
  await expect(page.locator("#drill-question")).toContainText("current route's timings");
  await expect(page.locator("#drill-question")).toContainText("120 available minutes");
  await page.locator("#drill-answer-a").fill("6");
  await page.locator("#drill-answer-b").fill("reviewer");
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toHaveText("2 / 2");
  await page.getByRole("button", { name: "Close" }).click();

  await preparePrint(page);
  await expect(page.locator("#print-sheet")).toContainText("Accounting");
  await page.emulateMedia({ media: "screen" });

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#feasible-units")).toHaveText("4 served");
  await expect(page.locator("#requested-load")).toContainText("72 of 120 min");
  await expect(page.locator(".topbar__title h1")).toContainText("Accounting");
  await page.locator("#open-fieldlog").click();
  await expect(page.locator("#log-list li")).toHaveCount(1);
  await expect(page.locator("#log-list")).toContainText("shop owner");
  await expect(page.locator("#log-list")).toContainText("q-cutoff");
  await expect(page.locator("#log-list")).toContainText("2/4");
  await page.getByRole("button", { name: "Close" }).click();
  await page.locator("#open-sources").click();
  await expect(page.locator("#source-list li")).toHaveCount(4);
});

/** Handbook 939: the assist-with-review preset is a child branch, not a mutation. */
test("the assist preset adds a machine step and a human review on a child", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-actions").click();
  await page.locator("#template-assist").click();
  await expect(page.locator("#template-preview")).toContainText("Assist with review");
  await expect(page.getByRole("article", { name: /Process:/ })).toHaveCount(3);
  await expect(page.getByRole("article", { name: /Constraint: Machine minutes/ })).toHaveCount(1);
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  await expect(page.locator("#save-state")).toHaveText("Saved");
});
