/**
 * M1.3 — read and navigate the notebook on a phone.
 *
 * Proves the phone contract rather than a screenshot: a vertical reader with no
 * horizontal overflow, selection driven by semantic node id, an inspector sheet
 * that opens on tap and returns to the overview in one action, and a reading
 * position that survives closing details.
 */
import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

const PHONE = { width: 390, height: 844 };

/** Create a notebook and wait for its drafted root to be committed. */
async function seeded(page: Page, label: string) {
  await page.goto("/");
  await page.locator("#topic-input").fill(`Accounting ${label}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Draft the starting outline" }).click();
  await expect(page.locator('[role="treeitem"]').first()).toBeVisible({ timeout: 40_000 });
  return new URL(page.url()).pathname.split("/").pop()!;
}

/** Expand every collapsed branch so the reader lists the whole tree. */
async function expandAll(page: Page) {
  for (let i = 0; i < 10; i += 1) {
    const twist = page.locator('[role="treeitem"][aria-expanded="false"] .twist');
    if ((await twist.count()) === 0) return;
    // The twisty is the expand affordance; a row tap only selects.
    await twist.first().click({ force: true });
    await page.waitForTimeout(120);
  }
}

/** Rows are a tree: the title lives in its own element, not the twisty glyph. */
function rowTitle(page: Page) {
  return page.locator('[role="treeitem"][aria-selected="true"] .outline-title-text');
}

test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

test("a phone reader lists objects without horizontal overflow", async ({
  page, alice,
}) => {
  await seeded(page, `phone ${Date.now()}`);
  await expandAll(page);

  // A collapsed tree legitimately shows one row; expanding reveals the branch.
  const rows = page.locator('[role="treeitem"]');
  expect(await rows.count()).toBeGreaterThan(2);

  // The outline is a vertical reader, not a canvas: no sideways scrolling.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  // Uncertainty is visible as text, not colour alone.
  const labels = await page.locator(".outline-row .tag").allInnerTexts();
  expect(labels.join(" ")).toMatch(
    /verified observation|sourced report|inference|assumption|hypothesis|unknown/i,
  );

  // There is no horizontal-only action: the canvas switch is desktop-only.
  await expect(page.getByRole("button", { name: "Canvas" })).toHaveCount(0);
});

test("tap opens a sheet, and closing returns to the same row", async ({
  page, alice,
}) => {
  await seeded(page, `sheet ${Date.now()}`);
  await expandAll(page);

  const first = page.locator('[role="treeitem"]').first();
  await first.tap();
  const title = (await rowTitle(page).innerText()).trim();
  expect(title.length).toBeGreaterThan(0);

  // The inspector is a modal dialog on a phone, not a squeezed side panel.
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute("aria-modal", "true");
  await expect(sheet).toContainText(title);

  // Closing restores the reading position to the same row.
  await sheet.getByRole("button", { name: "Close" }).tap();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(rowTitle(page)).toHaveText(title);
});

test("the selected object survives rotation", async ({ page, alice }) => {
  await seeded(page, `rotate ${Date.now()}`);
  await expandAll(page);

  const first = page.locator('[role="treeitem"]').first();
  await first.tap();
  const title = (await rowTitle(page).innerText()).trim();

  // Landscape: the same semantic object stays selected.
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(rowTitle(page)).toHaveText(title);

  // And the sheet is dismissed on rotation rather than orphaned.
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
