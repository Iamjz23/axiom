import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook M1.4 / F05: native print used to start asynchronous refreshes and
 * then print from whatever render happened to be current. The repair is one
 * prepared artifact: the sharing state is read once, the page is built from the
 * values that read returned, and only that prepared copy prints. A keyboard or
 * browser print with no preparation gets a neutral page, never the workspace.
 */
test("the workspace never prints itself, and a private source withholds the numbers", async ({
  page,
}) => {
  // The native dialog cannot be driven headlessly; capture the call instead.
  await page.addInitScript(() => {
    (window as unknown as { __printed: number }).__printed = 0;
    window.print = () => {
      (window as unknown as { __printed: number }).__printed += 1;
    };
  });
  await openSeed(page);

  // No preparation: the neutral sheet prints, not the workspace.
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#print-sheet-neutral")).toBeVisible();
  await expect(page.locator("#print-sheet")).toHaveCount(0);
  await expect(page.locator(".app-shell")).toBeHidden();
  await page.emulateMedia({ media: "screen" });

  // Prepare the pilot document, then print through the one authorized action.
  await page.locator("#open-export").click();
  await page.locator("#doc-pilot").click();
  await page
    .getByRole("dialog", { name: "Export" })
    .getByRole("button", { name: "Close" })
    .click();
  await page.locator("#print-card").click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);
  await expect(page.locator("#print-sheet")).toContainText("CAD 72");
  await expect(page.locator("body")).toHaveAttribute("data-print-ready", "true");
  // The browser fires this after the dialog closes; the next print must start
  // neutral again rather than reuse the prepared page.
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect(page.locator("body")).not.toHaveAttribute("data-print-ready", "true");

  // A private source now exists. The next print must be built from a fresh read
  // that includes it, so the money is withheld instead of the previous 72.
  await page.locator("#open-sources").click();
  const sources = page.getByRole("dialog", { name: "Sources" });
  await expect(sources).toBeVisible();
  await sources.locator("#source-title").fill("Synthetic private note");
  await sources.locator("#source-text").fill("Synthetic record: the reviewer held nine of ten invoices.");
  await expect(sources.locator("#source-share")).toHaveValue("private");
  await sources.locator("#save-source").click();
  await expect(sources.locator("#source-list")).toContainText("Synthetic private note");
  await sources.getByRole("button", { name: "Close" }).click();

  await page.locator("#print-card").click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(2);
  await expect(page.locator("#print-sheet")).toContainText("withheld");
  await expect(page.locator("#print-sheet")).not.toContainText("CAD 72");

  // The download is the other outward channel and must withhold the same facts.
  await page.locator("#open-export").click();
  await page.locator("#doc-pilot").click();
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#download-markdown").click();
  const download = await downloadPromise;
  const text = await readFile((await download.path()) ?? "", "utf8");
  expect(text).toContain("withheld");
  expect(text).not.toContain("CAD 72");
  expect(text).not.toContain("Synthetic record: the reviewer held nine of ten invoices.");
});
/**
 * Handbook M1.4 acceptance: a permission read failure suppresses the affected
 * content. The code path fails closed, but until now no journey pinned it: a
 * 500 from the dependency read must close print AND download, not fall back to
 * the last render.
 */
test("a permission read failure closes print and download instead of reusing a page", async ({
  page,
}) => {
  const messages: string[] = [];
  page.on("dialog", async (dialog) => {
    messages.push(dialog.message());
    await dialog.accept();
  });
  await openSeed(page);
  await page.route("**/api/blueprints/*/outward-envelope*", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ code: "unavailable", message: "dependency graph unavailable" }),
    }),
  );

  await page.locator("#print-card").click();
  await expect.poll(() => messages.join(" ")).toContain("could not be read");
  await expect(page.locator("#print-sheet")).toHaveCount(0);

  const downloads: string[] = [];
  page.on("download", (download) => downloads.push(download.suggestedFilename()));
  await page.locator("#open-export").click();
  await page.locator("#doc-pilot").click();
  await page.locator("#download-markdown").click();
  await expect.poll(() => messages.length).toBeGreaterThanOrEqual(2);
  expect(downloads).toHaveLength(0);
});

/**
 * W2b / D-05: the print is prepared once with an expiry and a generation ID, and
 * the server confirms both just before the printer is called. A refused release
 * (here an expired artifact, then a changed generation) must not reach the
 * printer and must name why.
 */
test("a prepared print is refused at the printer when expired or from an older generation", async ({
  page,
}) => {
  const messages: string[] = [];
  page.on("dialog", async (dialog) => {
    messages.push(dialog.message());
    await dialog.accept();
  });
  await page.addInitScript(() => {
    (window as unknown as { __printed: number }).__printed = 0;
    window.print = () => {
      (window as unknown as { __printed: number }).__printed += 1;
    };
  });
  await openSeed(page);
  const printed = () =>
    page.evaluate(() => (window as unknown as { __printed: number }).__printed);

  // The sheet carries the generation it was prepared under.
  await page.locator("#print-card").click();
  await expect.poll(printed).toBe(1);
  await expect(page.locator("#print-stamp")).toHaveAttribute("data-generation", /^gen_[0-9a-f]{16}$/);
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));

  // The server says the prepared print expired: nothing prints, the reason is named.
  await page.route("**/print-artifacts/release", (route) =>
    route.fulfill({
      status: 410,
      contentType: "application/json",
      body: JSON.stringify({ code: "print_expired", message: "The prepared print has expired." }),
    }),
  );
  await page.locator("#print-card").click();
  await expect.poll(() => messages.join(" ")).toContain("print_expired");
  expect(await printed()).toBe(1);
  await expect(page.locator("body")).not.toHaveAttribute("data-print-ready", "true");

  // A later generation: the sharing state moved on after preparing.
  await page.unroute("**/print-artifacts/release");
  await page.route("**/print-artifacts/release", (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ code: "print_generation_mismatch", message: "The sharing state changed." }),
    }),
  );
  await page.locator("#print-card").click();
  await expect.poll(() => messages.join(" ")).toContain("print_generation_mismatch");
  expect(await printed()).toBe(1);
});
