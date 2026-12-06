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
