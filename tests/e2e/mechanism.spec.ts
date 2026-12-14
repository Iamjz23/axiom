import { visitProof } from "./proof";
import { expect, test, type Page } from "@playwright/test";

/**
 * Handbook M4.1 and D-37: the six operators are typed presets. A preset binds to
 * this route's own minutes, pools and owners, states its required artifact,
 * eligibility, accepted unit, bindings, edit, gate, load, fallback,
 * counterexample and evidence, and forks the whole candidate onto a child
 * branch. The live branch is never edited; the named preview is reused unless a
 * fork is explicitly asked for.
 */
async function openPack(page: Page, id: string) {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-" + id).count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator("#pack-" + id).click();
}

test("a mechanism applies on a fork, leaves the live branch untouched and reuses its preview", async ({
  page,
}) => {
  await openPack(page, "ap-exception");
  await page.getByRole("article", { name: /Process: Match receipt/ }).click();
  const before = await page.locator("#field-active-minutes").inputValue();

  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();
  await page.locator("#preview-mechanism-collect_earlier").click();
  const preview = page.locator("#mechanism-preview");
  await expect(preview).toContainText("Prefill the evidence");
  await expect(preview).toContainText("Required artifact:");
  await expect(preview).toContainText("Eligibility:");
  await expect(preview).toContainText("Accepted unit:");
  await expect(preview).toContainText("Expected structural edit:");
  await expect(preview).toContainText("Burden:");
  await expect(preview).toContainText("Added load:");
  await expect(preview).toContainText("Protected gate:");
  await expect(preview).toContainText("Fallback:");
  await expect(preview).toContainText("Counterexample:");
  await expect(preview).toContainText("Evidence to collect:");
  await expect(preview).toContainText("Stop if:");
  await expect(preview).toContainText("Rollback:");
  await page.locator("#mechanism-bindings summary").click();
  await expect(page.locator("#mechanism-bindings")).toContainText("assumption:");

  // Applying writes the complete candidate to a child branch.
  await page.locator("#apply-mechanism").click();
  await expect(page.locator("#mechanism-status")).toContainText("forked br_");
  await page.getByRole("article", { name: /Process: Match receipt/ }).click();
  const after = await page.locator("#field-active-minutes").inputValue();
  expect(after).not.toBe(before);

  // Back on the baseline the same step is unchanged: nothing leaked to it.
  await page.locator("#branch-select").selectOption({ index: 0 });
  await page.getByRole("article", { name: /Process: Match receipt/ }).click();
  await expect(page.locator("#field-active-minutes")).toHaveValue(before);

  // The second application reuses the same named preview and forks again.
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();
  await page.locator("#preview-mechanism-collect_earlier").click();
  await expect(page.locator("#apply-mechanism")).toBeEnabled();
  await page.locator("#apply-mechanism").click();
  await expect(page.locator("#mechanism-status")).toContainText("forked br_");

  // The applied child reports the named preview; a fork asks for a second one.
  await expect(page.locator("#apply-mechanism")).toBeDisabled();
  await page.locator("#fork-mechanism").click();
  await expect(page.locator("#mechanism-status")).toHaveText("fork_previewed");
  await expect(page.locator("#apply-mechanism")).toBeEnabled();
});

test("the remaining operators are typed presets with their own refusals", async ({ page }) => {
  await openPack(page, "ap-exception");

  // standardize_artifact applies locally: setup and an exception path are charged.
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();
  await page.locator("#preview-mechanism-standardize_artifact").click();
  await expect(page.locator("#mechanism-preview")).toContainText("reviewed standard form");
  await expect(page.locator("#mechanism-preview")).toContainText("schema-fit");
  await page.locator("#apply-mechanism").click();
  await expect(page.locator("#mechanism-status")).toContainText("forked br_");
  await page.getByRole("article", { name: /Process: Match receipt/ }).click();
  await expect(page.locator("#field-active-minutes")).toHaveValue("6");
  await expect(page.locator("#field-setup-minutes")).toHaveValue("1");

  // change_ownership cannot move the release without a granting claim.
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();
  await page.locator("#preview-mechanism-change_ownership").click();
  await expect(page.locator("#mechanism-preview [role=alert]")).toContainText("release authority");
  await expect(page.locator("#mechanism-rule")).toContainText("ownership_not_permitted");
  await expect(page.locator("#apply-mechanism")).toBeDisabled();

  // change_offer is typed but cannot be bound on a graph.
  await page.locator("#preview-mechanism-change_offer").click();
  await expect(page.locator("#mechanism-preview")).toContainText("not executable");
  await expect(page.locator("#mechanism-non-executable")).toContainText("not locally bindable");
  await expect(page.locator("#apply-mechanism")).toBeDisabled();
});

test("batching states its promise and rush route; unlike pools, it is refused", async ({ page }) => {
  await openPack(page, "retail-order");
  await page.getByRole("article", { name: /Economics: Store contribution/ }).click();
  await page.locator("#preview-mechanism-batch_compatible").click();
  const preview = page.locator("#mechanism-preview");
  await expect(preview).toContainText("Batch compatible work");
  await expect(preview).toContainText("Promise: 3 → 4 days");
  await expect(preview).toContainText("rush route");
  await expect(page.locator("#apply-mechanism")).toBeEnabled();

  // On the AP pack no service promise is recorded, so the cutoff is refused.
  await openPack(page, "ap-exception");
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();
  await page.locator("#preview-mechanism-batch_compatible").click();
  await expect(page.locator("#mechanism-preview [role=alert]")).toContainText("no service promise");
  await expect(page.locator("#apply-mechanism")).toBeDisabled();
});

test("the AP register separates the assumed 20% from the observed mix and names the manual fallback", async ({
  page,
}) => {
  await openPack(page, "ap-exception");
  await page.locator("#open-register").click();
  await expect(page.locator("#register-panel")).toBeVisible();
  // The assumed share carries its neighbouring integer counts and says what it
  // is not: a mix counted from the register.
  const assumed = page.locator("#register-assumed-share");
  await expect(assumed).toContainText("3 of 20 invoice exceptions (about 15%)");
  await expect(assumed).toContainText("4 of 20 invoice exceptions (about 20%)");
  await expect(assumed).toContainText("5 of 20 invoice exceptions (about 25%)");
  await expect(assumed).toContainText("not an observed mix");
  await expect(page.locator("#register-observed-share")).toContainText(
    "Observed on this register: 2 of 4",
  );
  // The optional human path beside the assisted route is named with its owner.
  await expect(page.locator("#register-manual-fallback")).toContainText("AP reviewer");
  await expect(page.locator("#register-manual-fallback")).toContainText("2 minute(s)");
});

test("a route where the work cannot move between pools is refused with its reason", async ({
  page,
}) => {
  await openPack(page, "retail-order");
  await page.getByRole("article", { name: /Economics: Store contribution/ }).click();
  await page.locator("#preview-mechanism-collect_earlier").click();
  await expect(page.locator("#mechanism-preview [role=alert]")).toContainText("same pool");
  await expect(page.locator("#apply-mechanism")).toBeDisabled();
});
