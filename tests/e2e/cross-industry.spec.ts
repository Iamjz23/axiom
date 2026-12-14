import { visitProof } from "./proof";
import { expect, test, type Page } from "@playwright/test";

/**
 * Handbook section 9, "Cross-industry correctness": shelf labels -> internal AP
 * -> freight broker -> a custom role inside one browser session. Each project
 * restores its own unit, owners, currency, selection and drill key, and a
 * project switch cannot carry another buyer's fee or claims.
 */

async function openLibraryPack(page: Page, packId: string) {
  await page.locator("#open-library").click();
  await expect(page.locator("#library-panel")).toBeVisible();
  await page.locator(`#pack-${packId}`).click();
  await expect(page.locator("#library-panel")).toBeHidden();
  await expect(page.locator("#save-state")).toHaveText("Saved");
}

test("shelf, AP, freight and a custom role keep their own contracts in one session", async ({ page }) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();

  // 1. The shelf training case: orders, a price, a modeled contribution.
  if (await page.locator("#start-seed").count()) {
    await page.locator("#start-seed").click();
  } else {
    await page.locator("#new-seed-kind").selectOption("shelf");
    await page.locator("#new-seed").click();
  }
  await expect(page.locator("#feasible-units")).toHaveText("6 served");
  await expect(page.locator("#requested-load")).toContainText("6 orders");
  await expect(page.locator("#contribution")).toContainText("CAD");
  await expect(page.locator("#case-brief")).toHaveCount(0);

  // 2. Internal AP: its own unit, its own release owner, and no invented price.
  await openLibraryPack(page, "ap-exception");
  await expect(page.locator("#case-brief")).toContainText("Finance operations");
  await expect(page.locator("#case-brief")).toContainText("AP lead");
  await expect(page.locator("#case-brief")).toContainText("Unit: invoice exception");
  await expect(page.locator("#feasible-units")).toHaveText("15 served");
  await expect(page.locator("#contribution")).toHaveText("unknown");
  await expect(page.locator("#requested-load")).toContainText("20 exceptions");
  await expect(page.locator(".rail")).toContainText("Compatible exceptions requested / week");
  // A selection belongs to the project it was made in.
  await page.locator('[data-family="process"]').first().click();
  await expect(page.getByTestId("inspector-body")).toBeVisible();

  // Edit AP before leaving it: 96 clerk minutes serves 12, not the pack's 15.
  await page.getByRole("article", { name: /Constraint: Clerk minutes/ }).click();
  await page.locator("#field-available-minutes").fill("96");
  await expect(page.locator("#feasible-units")).toHaveText("12 served");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  // 3. Freight brokerage: a different unit, a different owner and USD money.
  await openLibraryPack(page, "freight-load");
  await expect(page.locator("#case-brief")).toContainText("Freight brokerage");
  await expect(page.locator("#case-brief")).toContainText("Load coordinator");
  await expect(page.locator("#case-brief")).toContainText("Unit: load");
  await expect(page.locator("#feasible-units")).toHaveText("10 served");
  await expect(page.locator("#requested-load")).toContainText("25 loads");
  await expect(page.locator("#contribution")).toContainText("USD");
  await expect(page.getByTestId("inspector-body")).toHaveCount(0);

  // The pilot offer is this branch's offer, in this branch's currency.
  await page.locator("#open-export").click();
  await expect(page.locator("#export-panel")).toBeVisible();
  await page.locator("#doc-pilot").click();
  await expect(page.locator("#pilot-fee")).toBeVisible();
  await expect(page.locator(".drawer__body label", { has: page.locator("#pilot-fee") })).toContainText("USD");
  await expect(page.locator("#pilot-fee")).toHaveValue("");
  await page.locator("#export-panel .drawer__head button").click();
  await expect(page.locator("#export-panel")).toBeHidden();

  // The drill key is computed from this case's own pool and unit.
  await page.locator("#open-drill").click();
  await expect(page.locator("#drill-panel")).toBeVisible();
  const freightQuestion = await page.locator("#drill-question").innerText();
  expect(freightQuestion.toLowerCase()).toContain("load");
  expect(freightQuestion.toLowerCase()).not.toContain("invoice exception");
  await page.locator("#drill-panel .drawer__head button").click();
  await expect(page.locator("#drill-panel")).toBeHidden();

  // 4. A custom role: the learner's own word, every number still unknown.
  await page.locator("#new-seed-kind").selectOption("blank");
  await page.locator("#new-word").fill("logistics");
  await page.locator("#new-seed").click();
  await expect(page.locator("#requested-load")).toContainText("0 units");
  await expect(page.locator("#contribution")).toHaveText("unknown");
  await expect(page.locator("#case-brief")).toHaveCount(0);
  await page.locator('[data-family="demand"]').first().click();
  await expect(page.getByTestId("inspector-body")).toContainText("logistics");
  await expect(page.getByTestId("inspector-body")).toContainText("unknown");

  // 5. Reopening the AP investigation restores its contract, not the freight one.
  await page.locator("#open-library").click();
  await expect(page.locator("#library-panel")).toBeVisible();
  await page
    .locator("#library-recent li")
    .filter({ hasText: "Invoice exceptions" })
    .first()
    .getByRole("button")
    .click();
  await expect(page.locator("#case-brief")).toContainText("Finance operations");
  // Restoring the project, not re-creating it from the pack: the edited 96
  // clerk minutes returns, not the catalog's 120.
  await expect(page.locator("#feasible-units")).toHaveText("12 served");
  await page.getByRole("article", { name: /Constraint: Clerk minutes/ }).click();
  await expect(page.locator("#field-available-minutes")).toHaveValue("96");
  await expect(page.locator("#contribution")).toHaveText("unknown");
  await expect(page.locator("#requested-load")).toContainText("20 exceptions");
  await expect(page.locator("#contribution")).not.toContainText("USD");
});
