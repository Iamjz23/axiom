import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * T10: both documents render from the saved facts with no provider call. The
 * Markdown download carries the same numbers; the print sheet is the selected
 * document, not the interview card by accident.
 */
test("the interview card and the pilot proposal both render offline", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-export").click();
  await expect(page.locator("#export-preview")).toContainText("Interview card");
  await expect(page.locator("#export-preview")).toContainText("What I found");
  await expect(page.locator("#export-preview")).toContainText("CAD 72");
  await page.locator("#suggest-contents").click();
  await expect(page.locator("#battle-origin")).toHaveText("fixture");
  await expect(page.locator("#battle-ids")).toContainText("proof-evidence");

  // Printing while the drawer is open must print the page, not the drawer.
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".drawer")).toBeHidden();
  await expect(page.locator("#print-sheet")).toBeVisible();
  await expect(page.locator("#print-sheet")).toContainText("Selected evidence and questions");
  await page.emulateMedia({ media: "screen" });
  await expect(page.locator(".drawer")).toBeVisible();

  await page.locator("#doc-pilot").click();
  await expect(page.locator("#export-preview")).toContainText("Fee to agree");
  await page.locator("#pilot-fee").fill("60");
  await expect(page.locator("#export-preview")).toContainText("CAD 60");

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#download-markdown").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("axiom-pilot.md");
  const path = await download.path();
  const text = await readFile(path, "utf8");
  expect(text).toContain("Paid pilot proposal");
  expect(text).toContain("CAD 60");
  expect(text).toContain("Stop and handback");

  // Print is local: it calls the browser, never the API.
  const apiRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/")) apiRequests.push(request.url());
  });
  await page.evaluate(() => {
    (window as unknown as { printCalls: number }).printCalls = 0;
    window.print = () => {
      (window as unknown as { printCalls: number }).printCalls += 1;
    };
  });
  await page.locator("#print-document").click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { printCalls: number }).printCalls))
    .toBe(1);
  expect(apiRequests).toHaveLength(0);

  await page.getByRole("button", { name: "Close" }).click();
  await page.emulateMedia({ media: "print" });
  const sheet = page.locator("#print-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Paid pilot proposal");
  await expect(sheet).toContainText("CAD 60");
  await expect(sheet).not.toContainText("Interview card");
  await page.emulateMedia({ media: "screen" });
});
