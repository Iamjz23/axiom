import { expect, test, type Page } from "@playwright/test";

/**
 * Handbook M4.1: the mechanism is previewed against this route, bound to its own
 * minutes and owners, applied in one undoable command, reused rather than
 * re-derived on a second preview, and forked only when explicitly asked. A route
 * where the work cannot move between pools is refused with its reason.
 */
async function openPack(page: Page, id: string) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator(`#pack-${id}`).count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator(`#pack-${id}`).click();
}

test("a mechanism preview binds locally, applies in one undo and forks only when asked", async ({
  page,
}) => {
  await openPack(page, "ap-exception");
  await page.getByRole("article", { name: /Process: Match receipt/ }).click();
  const before = await page.locator("#field-active-minutes").inputValue();

  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();
  await page.locator("#preview-mechanism-prefill_inputs").click();
  const preview = page.locator("#mechanism-preview");
  await expect(preview).toContainText("Prefill the evidence");
  await expect(preview).toContainText("Burden:");
  await expect(preview).toContainText("Protected gate:");
  await expect(preview).toContainText("Stop if:");
  await expect(preview).toContainText("Rollback:");

  await page.locator("#apply-mechanism").click();
  await expect(page.locator("#mechanism-status")).toHaveText("applied");
  await page.getByRole("article", { name: /Process: Match receipt/ }).click();
  const after = await page.locator("#field-active-minutes").inputValue();
  expect(after).not.toBe(before);

  // One command restores the whole insertion.
  await page.locator("#undo-edit").click();
  await page.getByRole("article", { name: /Process: Match receipt/ }).click();
  await expect(page.locator("#field-active-minutes")).toHaveValue(before);

  // The second preview reuses the named proposal; Apply is no longer offered
  // until the route changes or a fork is asked for.
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();
  await page.locator("#preview-mechanism-prefill_inputs").click();
  await page.locator("#apply-mechanism").click();
  await expect(page.locator("#mechanism-status")).toHaveText("applied");
  await page.locator("#preview-mechanism-prefill_inputs").click();
  await expect(page.locator("#apply-mechanism")).toBeDisabled();
  await page.locator("#fork-mechanism").click();
  await expect(page.locator("#mechanism-status")).toHaveText("fork_previewed");
});

test("a route where the work cannot move between pools is refused with its reason", async ({
  page,
}) => {
  await openPack(page, "retail-order");
  await page.getByRole("article", { name: /Economics: Store contribution/ }).click();
  await page.locator("#preview-mechanism-prefill_inputs").click();
  await expect(page.locator("#mechanism-preview [role=alert]")).toContainText("same pool");
  await expect(page.locator("#apply-mechanism")).toBeDisabled();
});
