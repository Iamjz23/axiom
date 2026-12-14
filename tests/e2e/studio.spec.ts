import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 799 } });

async function capture(page: Page, label: string) {
  const destination = process.env.AXIOM_STUDIO_SCREENS;
  if (destination) {
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await page.screenshot({ path: join(destination, label + ".png"), animations: "disabled" });
  }
}

async function enterStudio(page: Page) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#studio-injector").count())) {
    await page.locator("#studio-target").click();
  }
  await expect(page.locator("#studio-injector")).toBeVisible();
}

test("Studio: launch an assumed model, edit its inputs and inspect proof without leaving the model", async ({ page }) => {
  await enterStudio(page);
  await capture(page, "injector");
  await page.locator("#studio-prompt").fill("Repair booking capacity");
  await page.locator("#lens-client_pitch").click();
  await page.locator("#template-service").click();
  await expect(page.locator("#studio-injector")).toHaveCount(0, { timeout: 5000 });
  await expect(page.locator("#studio-hud")).toBeVisible({ timeout: 5000 });
  await expect(page.locator("#studio-quick-bar")).toContainText("Assumed");
  await expect(page.locator("#studio-header > [data-control]")).toHaveCount(5);
  await expect(page.locator("#open-field-records")).not.toBeVisible();
  const bounds = await page.locator("#studio-hud").boundingBox();
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(799);
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
  await capture(page, "service");
  await page.locator("#quick-volume").fill("37");
  await page.locator("#quick-volume").press("Enter");
  await expect(page.locator("#quick-volume")).toHaveValue("37");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator("#mode-proof").click();
  await expect(page.locator("#open-field-records")).toBeVisible();
  await expect(page.locator("#orders-input")).toHaveValue("37");
  await capture(page, "proof");
  await page.locator("#mode-studio").click();
  await expect(page.locator("#quick-volume")).toHaveValue("37");
});

test("Studio: typed import, live pool readings and safe branch deletion survive a reload", async ({ page }) => {
  await enterStudio(page);
  await page.locator("#studio-file").setInputFiles({
    name: "not-valid.axiom.json", mimeType: "application/json", buffer: Buffer.from('{"version":1}'),
  });
  await expect(page.locator("#studio-injector [role=alert]")).toBeVisible();
  await page.locator("#studio-file").setInputFiles("fixtures/studio/ap.axiom.json");
  await expect(page.locator("#studio-injector")).toHaveCount(0);
  const hud = page.locator("#studio-hud");
  await expect(hud).toContainText("105.26%");
  await expect(hud).toContainText("1 deferred");
  await expect(hud).toContainText("1,200 s");
  await expect(page.locator("#quick-price")).toHaveValue("");
  await expect(page.locator("#quick-volume")).not.toBeEditable();
  await expect(page.locator("#delete-branch")).toBeDisabled();
  const baseline = await page.locator("#branch-select").inputValue();
  await page.reload();
  await expect(hud).toContainText("105.26%");
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
  await capture(page, "invoices");
  await page.locator("#fork-button").click();
  await expect(page.locator("#branch-select")).not.toHaveValue(baseline);
  await page.locator("#quick-team").fill("2");
  await page.locator("#quick-team").press("Enter");
  await expect(hud).toContainText("52.63%");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator("#delete-branch").click();
  await page.keyboard.press("Escape");
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  await page.locator("#delete-branch").click();
  await page.locator("#confirm-delete-branch").click();
  await expect(page.locator("#branch-select")).toHaveValue(baseline);
  await expect(page.locator("#branch-select option")).toHaveCount(1);
  await expect(hud).toContainText("105.26%");
});

test("Studio: keyboard, reduced motion, forced colours and a 200% viewport", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await enterStudio(page);
  await page.locator("#template-role").press("Enter");
  await expect(page.locator("#studio-injector")).toHaveCount(0);
  await expect(page.locator("#studio-hud")).toBeVisible();
  await page.locator("#quick-price").fill("0");
  await page.locator("#quick-price").press("Enter");
  await expect(page.locator("#quick-price")).toHaveValue("0.00");
  await page.locator("#quick-price").fill("");
  await page.locator("#quick-price").press("Enter");
  await expect(page.locator("#quick-price")).toHaveValue("");
  await page.locator("#studio-target").press("Enter");
  await expect(page.locator("#studio-injector")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#studio-target")).toBeFocused();
  await page.locator("#open-export").press("Enter");
  await expect(page.locator("#walk-bundle")).toBeFocused();
  await page.locator("#walk-details").press("Enter");
  await expect(page.locator("#export-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#open-export")).toBeFocused();
  await page.getByRole("article", { name: /Clarify requirements/ }).locator(".card__title").click();
  await expect(page.locator("#inspector")).toBeVisible();
  await capture(page, "inspector");
  await page.setViewportSize({ width: 683, height: 384 });
  await expect(page.locator("#studio-header")).toBeVisible();
  await expect.poll(() => page.locator(".app-shell").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await capture(page, "zoom");
  await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active" });
  await page.locator("#quick-volume").focus();
  await expect(page.locator("#quick-volume")).toBeFocused();
  await expect(page.locator("#quick-volume")).toHaveCSS("animation-name", "none");
  await capture(page, "forced");
});
