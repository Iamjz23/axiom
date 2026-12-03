/**
 * M3.2 on a phone — the clause names a phone edit for a reason.
 *
 * Until this ticket the phone sheet was a *reader*: it showed the object, its
 * evidence and its history, and had no way to type. A claim that a phone's
 * offline edit survives reconnection was therefore not merely unproven, it was
 * impossible. This spec drives a Pixel-sized viewport, opens the sheet, edits the
 * body there, loses the network, gets a desktop edit committed against the same
 * revision, and reconnects.
 *
 * Runs in the `phone` project (testMatch includes `phone`), so the touch device
 * and 390×844 viewport come from the project config rather than a local override.
 */
import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

// The desktop project runs every spec, so the form factor is declared here rather
// than assumed from the project name — the same pattern `mobile_reader.spec.ts`
// uses, which makes the journey run on the real touch device AND as a narrow
// desktop viewport.
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

async function seeded(page: Page, label: string, csrf: string) {
  await page.goto("/");
  await page.locator("#topic-input").fill(`Phone conflict ${label}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  // A note to edit. On a phone an empty notebook has no row to open, so seed the
  // object through the same API the desktop uses.
  const snapshot = await page.request.get(`/v1/notebooks/${id}/snapshot`);
  const branchId = (await snapshot.json()).branches[0].branch.branch_id as string;
  const nodeId = crypto.randomUUID();
  const created = await page.request.post(`/v1/notebooks/${id}/commands`, {
    headers: { "X-CSRF-Token": csrf },
    data: {
      schema_version: 1,
      command_id: crypto.randomUUID(),
      branch_id: branchId,
      operations: [{
        kind: "create_node", node_id: nodeId, node_type: "note",
        title: "Mobile wording", body: "Original wording.", epistemic_status: "unknown",
      }],
    },
  });
  expect(created.ok()).toBeTruthy();
  await page.reload();
  return { id, branchId, nodeId };
}

test("a phone's offline edit survives reconnection and offers a conflict sheet", async ({
  page, alice,
}) => {
  const { id, branchId, nodeId } = await seeded(page, `${Date.now()}`, alice.csrf);

  // The row exists in the phone reader; tapping it opens the sheet.
  await expect(page.locator(`[data-node-id="${nodeId}"]`)).toBeVisible({ timeout: 25_000 });
  await page.locator(`[data-node-id="${nodeId}"]`).tap();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  // The editor is inside the sheet: this is the affordance that did not exist.
  await dialog.getByRole("button", { name: "Edit object" }).tap();
  await page.locator("#node-editor-body").fill("Typed on the phone, offline.");

  await page.context().setOffline(true);
  await page.locator(".node-editor").getByRole("button", { name: "Save changes" }).tap();
  await expect(page.locator(".node-editor")).toContainText(/waiting|queued|offline/i);

  // A desktop edit lands against the revision the phone was reading.
  const desktop = await page.request.post(`/v1/notebooks/${id}/commands`, {
    headers: { "X-CSRF-Token": alice.csrf },
    data: {
      schema_version: 1,
      command_id: crypto.randomUUID(),
      branch_id: branchId,
      operations: [{
        kind: "edit_node", node_id: nodeId, expected_revision: 1,
        patch: { body: "Typed on the desktop, online." },
      }],
    },
  });
  expect(desktop.ok()).toBeTruthy();

  await page.context().setOffline(false);
  const sheet = page.getByRole("dialog", { name: /changed while you were editing/i });
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  await expect(sheet.getByTestId("conflict-mine")).toContainText("Typed on the phone");
  await expect(sheet.getByTestId("conflict-theirs")).toContainText("Typed on the desktop");

  // The phone sheet is usable at this width: no horizontal overflow, and the
  // choices are tappable.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await sheet.getByRole("button", { name: /save the merged text/i }).tap();
  await expect(sheet).toHaveCount(0, { timeout: 25_000 });

  await expect
    .poll(async () => {
      const snapshot = await page.request.get(`/v1/notebooks/${id}/snapshot`);
      return (await snapshot.json()).branches[0].nodes
        .find((n: { node_id: string }) => n.node_id === nodeId)?.body as string;
    }, { timeout: 25_000 })
    .toContain("Typed on the phone");
});
