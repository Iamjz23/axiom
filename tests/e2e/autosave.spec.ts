/**
 * D1 — a typed draft survives a reload, and only an acknowledged commit clears it.
 *
 * Oracle 1 from the wave-a card. Written before the implementation: on the tree
 * that lacks draft_cache.ts this must fail, or the test proves nothing.
 *
 * The reload is real (page.reload), so this exercises the actual storage the
 * product uses rather than an in-memory stub.
 */
import { test, expect } from "./fixtures";

async function openNotebook(page: import("@playwright/test").Page, label: string) {
  await page.goto("/");
  await page.locator("#topic-input").fill(`Draft ${label}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  return new URL(page.url()).pathname.split("/").pop()!;
}

async function committed(page: import("@playwright/test").Page, id: string) {
  const response = await page.request.get(`/v1/notebooks/${id}/snapshot`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()).branches[0] as {
    nodes: Array<{ node_id: string; title: string; body: string; revision: number }>;
  };
}

test("a typed draft survives a reload", async ({ page, alice }) => {
  const id = await openNotebook(page, `survive ${Date.now()}`);

  // A note to edit.
  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".node-editor input[type='text']").fill("Checklist wording");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect
    .poll(async () => (await committed(page, id)).nodes.map((n) => n.title),
          { timeout: 15_000 })
    .toContain("Checklist wording");

  const branch = await committed(page, id);
  const node = branch.nodes.find((n) => n.title === "Checklist wording")!;

  // Select it and start typing, without saving.
  await page.locator(`[data-node-id="${node.node_id}"]`).click();
  await page.getByRole("button", { name: "Edit object" }).click();
  await page.locator("#node-editor-body").fill("Half a sentence I have not saved");

  // Reload — the classic way work disappears.
  await page.reload();
  await expect(page.locator(`[data-node-id="${node.node_id}"]`)).toBeVisible({ timeout: 20_000 });
  await page.locator(`[data-node-id="${node.node_id}"]`).click();

  // The editor reopens itself with the draft, because a silent draft nobody can
  // see is the same as no draft at all.
  const body = page.locator("#node-editor-body");
  await expect(body).toBeVisible({ timeout: 10_000 });
  await expect(body).toHaveValue("Half a sentence I have not saved");

  // The notebook itself was not changed by typing.
  const after = await committed(page, id);
  const untouched = after.nodes.find((n) => n.node_id === node.node_id)!;
  expect(untouched.revision).toBe(node.revision);
  expect(untouched.body).not.toContain("Half a sentence");
});

test("saving clears the draft, but a failed save keeps it", async ({ page, alice }) => {
  const id = await openNotebook(page, `clear ${Date.now()}`);

  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".node-editor input[type='text']").fill("Clear me");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect
    .poll(async () => (await committed(page, id)).nodes.map((n) => n.title),
          { timeout: 15_000 })
    .toContain("Clear me");

  const node = (await committed(page, id)).nodes.find((n) => n.title === "Clear me")!;
  await page.locator(`[data-node-id="${node.node_id}"]`).click();
  await page.getByRole("button", { name: "Edit object" }).click();
  await page.locator("#node-editor-body").fill("Saved wording");
  await page.getByRole("button", { name: "Save changes" }).click();

  // The commit is acknowledged, so the object advances.
  await expect
    .poll(async () => (await committed(page, id)).nodes
      .find((n) => n.node_id === node.node_id)?.body, { timeout: 15_000 })
    .toBe("Saved wording");

  // And a reload shows the committed text, with no stale draft resurrecting.
  await page.reload();
  await expect(page.locator(`[data-node-id="${node.node_id}"]`)).toBeVisible({ timeout: 20_000 });
  await page.locator(`[data-node-id="${node.node_id}"]`).click();
  await page.getByRole("button", { name: "Edit object" }).click();
  await expect(page.locator("#node-editor-body")).toHaveValue("Saved wording");
});

test("a refused save keeps the text instead of discarding it", async ({ page, alice }) => {
  const id = await openNotebook(page, `refused ${Date.now()}`);

  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".node-editor input[type='text']").fill("Refusal target");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect
    .poll(async () => (await committed(page, id)).nodes.map((n) => n.title),
          { timeout: 15_000 })
    .toContain("Refusal target");

  const node = (await committed(page, id)).nodes.find((n) => n.title === "Refusal target")!;
  await page.locator(`[data-node-id="${node.node_id}"]`).click();
  await page.getByRole("button", { name: "Edit object" }).click();
  await page.locator("#node-editor-body").fill("Text that must not vanish");

  // Make the write fail the way a real stale revision does.
  await page.route(`**/v1/notebooks/${id}/commands`, (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        code: "revision_conflict",
        message: "target revision changed; refresh and reapply",
        current_revision: node.revision + 1,
        recovery_action: "refresh_and_reapply",
      }),
    }),
  );

  await page.locator(".node-editor").getByRole("button", { name: "Save changes" }).click();
  // A conflict is a decision, not a dead end: since M3.2 the refusal opens the
  // conflict sheet rather than printing an error string. Both sides are shown and
  // the person's own words are the first thing they see.
  const sheet = page.getByRole("dialog", { name: /changed while you were editing/i });
  await expect(sheet).toBeVisible({ timeout: 15_000 });
  await expect(sheet.getByTestId("conflict-mine")).toContainText("Text that must not vanish");
  await expect(page.locator("#node-editor-body")).toHaveValue("Text that must not vanish");

  // Deferring the decision keeps the draft: closing the sheet is not discarding.
  await sheet.getByRole("button", { name: /decide later/i }).click();
  await expect(sheet).toHaveCount(0);
  await page.unroute(`**/v1/notebooks/${id}/commands`);
  await page.reload();
  await expect(page.locator(`[data-node-id="${node.node_id}"]`)).toBeVisible({ timeout: 20_000 });
  await page.locator(`[data-node-id="${node.node_id}"]`).click();
  await expect(page.locator("#node-editor-body")).toHaveValue("Text that must not vanish");
});
