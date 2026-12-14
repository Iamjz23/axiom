import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";
import { preparePrint } from "./open";

/**
 * Handbook section 7, playbook 7: "Build an exception register with case key,
 * duplicate candidate, receipt reference, amount and currency, standard or
 * exception path, verifier, decision time and outcome. Produce a one-page
 * disposition memo explaining an ordinary invoice and one ambiguous pair."
 */
test("the AP case produces a disposition memo from its own register", async ({ page }) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  // The empty start gate shows the library inline; a running project opens it.
  if (!(await page.locator("#scenario-library").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator("#pack-ap-exception").click();
  await expect(page.locator("#feasible-units")).toHaveText("15 served");

  await page.locator("#open-export").click();
  await page.locator("#doc-disposition").click();
  const preview = page.locator("#export-preview");
  // The kicker names the document that is actually selected.
  await expect(preview.locator(".print-kicker")).toHaveText("AXIOM · disposition memo");
  await expect(preview).toContainText("Disposition memo");
  await expect(preview).toContainText("The register");
  await expect(preview).toContainText("4 case(s): 2 released, 1 held, 1 escalated");
  await expect(preview).toContainText("2 duplicate candidate(s)");
  // The amounts stay in their own currency and add up.
  await expect(preview).toContainText("CAD 1,124");
  // An ordinary case and the ambiguous pair are both explained.
  await expect(preview).toContainText("EXC-2055 · standard path");
  await expect(preview).toContainText("EXC-2055 (released, receipt GRN-1180) and EXC-2061");
  await expect(preview).toContainText("share one receipt reference");
  // No duplicate was released, so the stop condition reports clean.
  await expect(preview).toContainText("No duplicate candidate was released");
  // The held case is aged from its own decision date, whatever today is.
  await expect(preview).toContainText(/an unresolved case is \d+ day\(s\) old/);

  // The memo prints as one page with the same content, after one prepared check.
  await preparePrint(page, { kind: "disposition" });
  const sheet = page.locator("#print-sheet");
  await expect(sheet).toContainText("Disposition memo");
  await expect(sheet.locator(".print-kicker")).toHaveText("AXIOM · disposition memo");
  await expect(sheet).toContainText("EXC-2061");
  await page.emulateMedia({ media: "screen" });
});
