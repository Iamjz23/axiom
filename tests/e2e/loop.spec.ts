import { expect, test } from "@playwright/test";

/**
 * Handbook M5.2: the loop runs on one frozen baseline, keeps an undecided
 * release unresolved, can end with no acceptable redesign, and reports the same
 * result twice.
 */
test("the loop proposes, replays and decides without inventing an accepted design", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-ap-exception").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  // The serial AP case: both presets apply, and both introduce an undecided gate.
  await page.locator("#pack-ap-exception").click();
  await page.getByRole("article", { name: /Economics: Exceptions released/ }).click();

  await page.locator("#run-loop").click();
  const status = page.locator("#loop-status");
  await expect(status).toHaveAttribute("data-status", "done");
  await expect(status).toContainText("no acceptable redesign");
  await expect(page.locator("#loop-report")).toContainText("2 replay(s)");
  const first = await status.textContent();
  const proposals = await page.locator("#loop-report li").count();
  expect(proposals).toBe(2);
  await expect(page.locator("#loop-report")).toContainText("release is unknown");

  await page.locator("#run-loop").click();
  await expect(status).toHaveText(first ?? "");
});
