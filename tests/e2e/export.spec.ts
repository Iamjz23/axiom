import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { preparePrint } from "./open";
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
  await expect(page.locator("#export-preview")).toContainText("Selected evidence and questions");
  await page.locator("#suggest-contents").click();
  await expect(page.locator("#battle-origin")).toHaveText("fixture");
  await expect(page.locator("#battle-ids")).toContainText("proof-evidence");

  // Printing while the drawer is open prints the prepared page, not the drawer.
  await preparePrint(page, { kind: "interview" });
  await expect(page.locator(".drawer")).toBeHidden();
  await expect(page.locator("#print-sheet")).toContainText("Selected evidence and questions");
  await expect(page.locator("#print-sheet")).toContainText("Synthetic — rehearsal data");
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
  // PROOF-2: the seed is a rehearsal, and the downloaded bytes say so.
  expect(text).toContain("**Synthetic — rehearsal data.**");
  expect(text).toContain("_Synthetic — rehearsal data · ");

  // Print is local: no provider call, and the page is composed on this machine.
  // Handbook 5 step 8 does require the sharing state to be rechecked at print
  // time, so the only API traffic allowed here is that recheck - a hosted model
  // call would be the failure this journey is about.
  await expect(page.locator("#save-state")).toHaveText("Saved");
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
  const providerCall = apiRequests.filter(
    (url) => url.includes("/actions") || url.includes("/deconstruct") || url.includes("/usage"),
  );
  expect(providerCall).toHaveLength(0);
  // The recheck itself is allowed and expected: one envelope read (sources, logs
  // and the dependency blockers come back in it), the release check on the
  // prepared print, and a flush of any pending draft before composing.
  expect(
    apiRequests.every((url) => /sources|logs|outward-envelope|print-artifacts|blueprints|branches/.test(url)),
  ).toBe(true);
  // One print envelope. The drawer's preview reads its own `markdown` envelope (R1-3)
  // when the drawer opens and when the saved revision moves, so only the print
  // destination is counted here.
  expect(apiRequests.filter((url) => /outward-envelope.*destination=print/.test(url))).toHaveLength(1);
  expect(apiRequests.filter((url) => url.includes("outward-blockers"))).toHaveLength(0);

  await page.getByRole("button", { name: "Close" }).click();
  await page.emulateMedia({ media: "print" });
  const sheet = page.locator("#print-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Paid pilot proposal");
  await expect(sheet).toContainText("CAD 60");
  await expect(sheet).not.toContainText("Interview card");
  await page.emulateMedia({ media: "screen" });
});

/**
 * T10: the pilot offer is branch state, not drawer state. Reload must keep the
 * fee, deliverable, payment trigger and stop rule.
 */
test("the pilot offer survives a reload", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-export").click();
  await page.locator("#doc-pilot").click();
  await page.locator("#pilot-fee").fill("60");
  await page.locator("#pilot-deliverable").fill("Two-hour diagnostic");
  await page.locator("#pilot-payment-trigger").fill("On delivery of the replay");
  await page.locator("#pilot-stop-rule").fill("Stop if the data is missing");
  await expect(page.locator("#save-state")).toHaveText("Saved");

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-export").click();
  await page.locator("#doc-pilot").click();
  await expect(page.locator("#pilot-fee")).toHaveValue("60");
  await expect(page.locator("#pilot-deliverable")).toHaveValue("Two-hour diagnostic");
  await expect(page.locator("#export-preview")).toContainText("Two-hour diagnostic");
  await expect(page.locator("#export-preview")).toContainText("On delivery of the replay");
  await expect(page.locator("#export-preview")).toContainText("Stop if the data is missing");
});

/**
 * Handbook 5 step 8: the permission recheck belongs at send time. A download is
 * an outward send, so it must ask the service for the current sharing state
 * before it writes a file - the drawer's document was composed from whatever
 * this tab last loaded.
 */
test("the markdown download rechecks the sharing state before writing the file", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-export").click();
  await expect(page.locator("#export-panel, .drawer").first()).toBeVisible();

  // The recheck is a network read: the source and observation lists.
  const recheck = page.waitForResponse(
    (response) => response.url().includes("/sources") && response.request().method() === "GET",
  );
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#download-markdown").click();
  await recheck;
  const download = await downloadPromise;
  const path = await download.path();
  const text = await readFile(path, "utf8");
  expect(text).toContain("Interview card");
});
