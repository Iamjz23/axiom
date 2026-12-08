import { PDFDocument } from "pdf-lib";
import { expect, test, type Page } from "@playwright/test";
import { openSeed } from "./open";

async function pageCount(page: Page, format: "Letter" | "A4"): Promise<number> {
  const pdf = await page.pdf({ format, printBackground: true });
  const document = await PDFDocument.load(pdf);
  return document.getPageCount();
}

/** T18: both outputs fit one printed page in both supported paper sizes. */
test("both documents are one page at Letter and A4", async ({ page }) => {
  await openSeed(page);
  await page.emulateMedia({ media: "print" });
  expect(await pageCount(page, "Letter")).toBe(1);
  expect(await pageCount(page, "A4")).toBe(1);

  await page.emulateMedia({ media: "screen" });
  await page.locator("#open-export").click();
  await page.locator("#doc-pilot").click();
  await page.locator("#pilot-fee").fill("60");
  await page.getByRole("button", { name: "Close" }).click();
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#print-sheet")).toContainText("Paid pilot proposal");
  expect(await pageCount(page, "Letter")).toBe(1);
  expect(await pageCount(page, "A4")).toBe(1);

  // Maximum-length title and an explicit revision on the printed page.
  await page.emulateMedia({ media: "screen" });
  const state = await (await page.request.get("/api/state")).json();
  const longTitle = "Shelf-label decision for a constrained operator week with a deadline".padEnd(
    120,
    "x",
  );
  const created = await page.request.post("/api/blueprints", {
    data: { title: longTitle, mode: "business", graph: state.branch.graph },
  });
  expect(created.ok()).toBeTruthy();
  const createdBody = (await created.json()) as { blueprint: { id: string } };
  await page.evaluate(
    (id) => localStorage.setItem("axiom:blueprint", id),
    createdBody.blueprint.id,
  );
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#print-sheet")).toContainText(longTitle);
  await expect(page.locator("#print-sheet")).toContainText("revision 0");
  await expect(page.locator("#print-sheet")).toContainText("serial-week/1");
  expect(await pageCount(page, "Letter")).toBe(1);
  expect(await pageCount(page, "A4")).toBe(1);
});

/** T18: repeat the page proof with a private observation present. */
test("a private observation prints one page with withheld figures", async ({ page }) => {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  const created = await page.request.post(
    `/api/blueprints/${state.blueprint.id}/sources`,
    {
      data: {
        title: "Private note",
        text: "A private timing note.",
        share_scope: "private",
      },
    },
  );
  expect(created.ok()).toBeTruthy();
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#print-sheet")).toContainText("withheld");
  expect(await pageCount(page, "Letter")).toBe(1);
  expect(await pageCount(page, "A4")).toBe(1);
});

/** Handbook 5 step 8: "Recheck permissions at send time and at print time." */
test("a permission revoked after load is applied before the page prints", async ({ page }) => {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  const created = await page.request.post(`/api/blueprints/${state.blueprint.id}/sources`, {
    data: { title: "Shared timing note", text: "A shareable timing note.", share_scope: "shareable" },
  });
  expect(created.ok()).toBeTruthy();
  const source = (await created.json()) as { id: string };
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.emulateMedia({ media: "print" });
  // Shareable while the drawer was loaded.
  await expect(page.locator("#print-sheet")).not.toContainText("withheld");

  // Revoked in another tab, with nothing in this one touched.
  const revoked = await page.request.patch(`/api/sources/${source.id}/share`, {
    data: { share_scope: "private" },
  });
  expect(revoked.ok()).toBeTruthy();

  // Printing must resolve the permission again; the stale client state said
  // shareable, and the printed page is the outward artifact. Chromium reports
  // window.print() as a no-op, but the recheck is a plain API call, so observe
  // it directly rather than waiting on a paint that keeps focus.
  // The toolbar is hidden under print media, so come back to screen to press the
  // real control, then read the sheet as it will be printed.
  await page.emulateMedia({ media: "screen" });
  const recheck = page.waitForResponse(
    (response) => response.url().includes("/sources") && response.request().method() === "GET",
  );
  await page.locator("#print-card").click();
  await recheck;
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#print-sheet")).toContainText("withheld", { timeout: 15000 });
});

/**
 * Handbook 5 step 8 names printing as an outward send. There are two print
 * controls and the drawer's used to call window.print() itself, so a revoked
 * scope still printed from the drawer while the toolbar button withheld.
 */
test("the export drawer's print button rechecks permissions as well", async ({ page }) => {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  const created = await page.request.post(`/api/blueprints/${state.blueprint.id}/sources`, {
    data: { title: "Shared timing note", text: "A shareable timing note.", share_scope: "shareable" },
  });
  expect(created.ok()).toBeTruthy();
  const source = (await created.json()) as { id: string };
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();

  // Revoked in another tab while this one holds a shareable set.
  const revoked = await page.request.patch(`/api/sources/${source.id}/share`, {
    data: { share_scope: "private" },
  });
  expect(revoked.ok()).toBeTruthy();

  await page.locator("#open-export").click();
  await expect(page.locator("#export-panel, .drawer").first()).toBeVisible();
  await page.evaluate(() => {
    window.print = () => undefined;
  });
  const recheck = page.waitForResponse(
    (response) => response.url().includes("/sources") && response.request().method() === "GET",
  );
  await page.locator("#print-document").click();
  await recheck;
  await expect(page.locator("#print-sheet")).toContainText("withheld");
});
