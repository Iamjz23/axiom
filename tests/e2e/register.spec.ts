import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";

/**
 * Handbook section 7, playbook 7: the register is branch data, so adding a case
 * is an ordinary edit that saves, forks and prints like any other input.
 */
test("a case can be added to the register and it reaches the memo", async ({ page }) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#scenario-library").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator("#pack-ap-exception").click();
  await expect(page.locator("#feasible-units")).toHaveText("15 served");

  await page.locator("#open-register").click();
  await expect(page.locator("#register-panel")).toBeVisible();
  await expect(page.locator("#register-rows > li[data-case]")).toHaveCount(4);
  await expect(page.locator("#register-summary")).toContainText("4 case(s): 2 released, 1 held, 1 escalated");
  await expect(page.locator("#register-pair")).toContainText("EXC-2055 and EXC-2061 share receipt GRN-1180");

  // Add a clean case: the summary moves and the row is there.
  await page.locator("#register-case").fill("EXC-2099");
  await page.locator("#register-receipt").fill("GRN-1301");
  await page.locator("#register-amount").fill("12.50");
  await page.locator("#register-verifier").fill("AP clerk");
  await page.locator("#register-decided").fill("2026-12-06");
  await page.locator("#register-outcome").selectOption("released");
  await page.locator("#register-add").click();
  await expect(page.locator("#register-rows > li[data-case]")).toHaveCount(5);
  await expect(page.locator("#register-row-case-exc-2099")).toContainText("CAD 12.5");
  await expect(page.locator("#register-summary")).toContainText("5 case(s): 3 released");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  // The register is branch data: it survives a reload like any other input.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-register").click();
  await expect(page.locator("#register-rows > li[data-case]")).toHaveCount(5);
  await expect(page.locator("#register-row-case-exc-2099")).toContainText("GRN-1301");

  // The disposition memo prints the new row without a second entry path.
  await page.keyboard.press("Escape");
  await expect(page.locator("#register-panel")).toBeHidden();
  await page.locator("#open-export").click();
  await page.locator("#doc-disposition").click();
  await expect(page.locator("#export-preview")).toContainText("5 case(s): 3 released");
  await expect(page.locator("#export-preview")).toContainText("CAD 1,136.5");

  // A duplicate candidate that was released is the stop condition, live.
  await page.getByRole("button", { name: "Close" }).first().click();
  await page.locator("#open-register").click();
  await page.locator("#register-case").fill("EXC-2100");
  await page.locator("#register-duplicate").check();
  await page.locator("#register-outcome").selectOption("released");
  await page.locator("#register-add").click();
  await expect(page.locator("#register-stop")).toContainText("EXC-2100");

  // Removing the row takes the warning with it.
  await page.locator("#register-remove-case-exc-2100").click();
  await expect(page.locator("#register-stop")).toHaveCount(0);
  await expect(page.locator("#register-rows > li[data-case]")).toHaveCount(5);
});
