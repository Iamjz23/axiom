import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * UX-09: a practice record links the frozen run it is about. The picker lists the notebook's
 * frozen runs; the chosen id is saved with the draft, survives a reload, and clearing it
 * unlinks the run.
 */
test("a frozen run is chosen in the protocol panel, saved with the draft and restored", async ({ page }) => {
  await openSeed(page);
  await page.locator("#fork-name").fill("Faster print");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  // Before any run is frozen there is nothing to pick.
  await page.locator("#open-protocol").click();
  await expect(page.locator("#protocol-decision")).toBeEnabled();
  await expect(page.locator("#protocol-run")).toHaveCount(0);
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.locator("#field-protocol")).toHaveCount(0);

  await page.locator("#compare-button").click();
  await expect(page.locator("#sweep-summary")).toBeVisible();
  await page.locator("#freeze-comparison").click();
  await expect(page.locator("#decision-run")).toContainText(/verified by local replay/);
  await page.keyboard.press("Escape");
  await expect(page.locator("#compare-panel")).toHaveCount(0);

  const ids = await page.evaluate(async () => {
    const stored = localStorage.getItem("axiom:blueprint");
    const runs = (await (await fetch(`/api/blueprints/${stored}/decision-runs`)).json()).items;
    return { blueprint: stored as string, run: runs[0].id as string, session: localStorage.getItem("axiom-session-id") };
  });

  await page.locator("#open-protocol").click();
  await expect(page.locator("#protocol-decision")).toBeEnabled();
  await expect(page.locator("#protocol-run")).toHaveValue("");
  await page.locator("#protocol-run").selectOption(ids.run);
  const read = async () =>
    (await (await page.request.get(`/api/blueprints/${ids.blueprint}/protocol-session?session_id=${ids.session}`)).json())
      .session;
  await expect.poll(async () => (await read())?.context?.decision_run_id, { timeout: 10_000 }).toBe(ids.run);
  expect((await read()).decision_run_id).toBe(ids.run);

  await page.getByRole("button", { name: "Close" }).click();
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-protocol").click();
  await expect(page.locator("#protocol-run")).toHaveValue(ids.run);

  await page.locator("#protocol-run").selectOption("");
  await expect
    .poll(async () => (await read())?.context?.decision_run_id ?? null, { timeout: 10_000 })
    .toBeNull();
});
