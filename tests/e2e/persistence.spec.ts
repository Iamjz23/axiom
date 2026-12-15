import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * T06: the save is a compare-and-swap. A reload restores the branch; a second
 * tab that saves from a stale revision gets 409 and keeps its draft visible.
 */
test("a save survives reload, and a stale second tab keeps its draft", async ({ page }) => {
  await openSeed(page);

  const slider = page.locator("#orders-slider");
  await slider.focus();
  for (let step = 0; step < 4; step += 1) await slider.press("ArrowRight");
  await expect(page.locator("#feasible-units")).toHaveText("8 served");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  const node = page.locator('.react-flow__node[data-id="print"]');
  const before = await node.boundingBox();
  if (!before) throw new Error("the print card has no box");
  await node.hover();
  await page.mouse.down();
  await page.mouse.move(before.x + 64, before.y + 36, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator("#save-state")).toHaveText("Saved");

  const savedState = await (await page.request.get("/api/state")).json();
  const savedPosition = savedState.branch.graph.nodes.find(
    (candidate: { id: string }) => candidate.id === "print",
  ).position as { x: number; y: number };

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#requested-load")).toContainText("120 of 100 min");
  await expect(page.locator("#feasible-units")).toHaveText("8 served");
  const restoredState = await (await page.request.get("/api/state")).json();
  const restoredPosition = restoredState.branch.graph.nodes.find(
    (candidate: { id: string }) => candidate.id === "print",
  ).position as { x: number; y: number };
  expect(Math.abs(restoredPosition.x - savedPosition.x)).toBeLessThan(1);
  expect(Math.abs(restoredPosition.y - savedPosition.y)).toBeLessThan(1);

  // A second tab opens at the same revision, then the first tab saves.
  const second = await page.context().newPage();
  await visitProof(second);
  await expect(second.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(second.locator("#feasible-units")).toHaveText("8 served");

  await slider.focus();
  await slider.press("Home");
  for (let step = 0; step < 7; step += 1) await slider.press("ArrowRight");
  await expect(page.locator("#feasible-units")).toHaveText("7 served");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  const secondSlider = second.locator("#orders-slider");
  await secondSlider.focus();
  await secondSlider.press("Home");
  for (let step = 0; step < 9; step += 1) await secondSlider.press("ArrowRight");
  await expect(second.locator("#save-state")).toHaveText("Conflict");
  await expect(second.locator(".save-banner")).toContainText("revision");
  await expect(second.locator("#requested-load")).toContainText("108 of 100 min");

  await second.locator("#reload-saved").click();
  await expect(second.locator("#feasible-units")).toHaveText("7 served");
  await expect(second.locator("#save-state")).toHaveText("Saved");
  await second.close();
});

test("a failed save keeps the editable draft, and a retry persists it", async ({ page }) => {
  await openSeed(page);
  let failOnce = true;
  await page.route("**/api/branches/*", async (route) => {
    if (route.request().method() === "PUT" && failOnce) {
      failOnce = false;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ code: "unavailable", message: "The save did not complete." }),
      });
      return;
    }
    await route.continue();
  });

  const slider = page.locator("#orders-slider");
  await slider.focus();
  await slider.press("ArrowRight");
  await expect(page.locator("#save-state")).toHaveText("Save unconfirmed");
  await expect(page.locator("#retry-save")).toHaveText("Retry same save");
  await expect(page.locator("#save-recovery")).toContainText("Last confirmed: revision 0");
  await expect(page.locator("#requested-load")).toContainText("84 of 100 min");
  await expect(slider).toHaveValue("7");

  await page.locator("#retry-save").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  const state = await (await page.request.get("/api/state")).json();
  const demand = state.branch.graph.nodes.find(
    (candidate: { id: string }) => candidate.id === "demand",
  );
  expect(demand.data.requestedUnits).toBe(7);
});
