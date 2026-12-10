import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook PROOF-2. Written, not yet run in this environment.
 *
 * The review drawer shows, per destination, whether an item would leave the app.
 * Withdrawing it appends a record that names it, the item then drops out of the
 * markdown, print and provider envelopes, and reinstating is a separate row that
 * does not by itself make it shareable again.
 */
test("withdrawing a source removes it from every outward destination", async ({ page }) => {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  const blueprintId = state.blueprint.id as string;
  const branchId = state.branch.id as string;
  const created = await (
    await page.request.post(`/api/blueprints/${blueprintId}/sources`, {
      data: {
        title: "Drawer note",
        text: "Two of four packets were complete on first pass.",
        share_scope: "shareable",
      },
    })
  ).json();

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-review").click();
  await expect(page.locator("#review-drawer")).toBeVisible();
  await page.locator("#drawer-kind").selectOption("source");
  await page.locator("#drawer-subject").selectOption(created.id);
  await expect(page.locator("#drawer-state")).toHaveAttribute("data-state", "standing");
  await expect(page.locator('[data-destination="provider"]')).toHaveAttribute("data-permitted", "yes");
  await page.locator("#drawer-open-source").click();
  await expect(page.locator("#drawer-source-text")).toContainText("Two of four packets");

  await page.locator("#drawer-actor").fill("Operator");
  await page.locator("#drawer-reason").fill("the buyer asked for it to be removed");
  await page.locator("#drawer-withdraw").click();
  await expect(page.locator("#drawer-state")).toHaveAttribute("data-state", "withdrawn");
  for (const destination of ["markdown", "print", "provider", "clipboard"]) {
    await expect(page.locator(`[data-destination="${destination}"]`)).toHaveAttribute("data-permitted", "no");
  }
  await expect(page.locator("#drawer-withdraw-note")).toContainText("already downloaded");

  for (const destination of ["markdown", "print", "provider"]) {
    const envelope = await (
      await page.request.get(
        `/api/blueprints/${blueprintId}/outward-envelope?destination=${destination}&branch_id=${branchId}`,
      )
    ).json();
    expect(envelope.withdrawn.map((item: { subject_id: string }) => item.subject_id)).toContain(created.id);
    expect(envelope.sources.find((source: { id: string }) => source.id === created.id).scope).toBe("private");
  }

  // The record is append-only: marking it shareable does not undo the withdrawal.
  const refused = await page.request.patch(`/api/sources/${created.id}/share`, {
    data: { share_scope: "shareable" },
  });
  expect(refused.status()).toBe(409);

  await page.locator("#drawer-reason").fill("the buyer agreed again");
  await page.locator("#drawer-reinstate").click();
  await expect(page.locator("#drawer-state")).toHaveAttribute("data-state", "standing");
  await expect(page.locator("#drawer-history li")).toHaveCount(2);
  await expect(page.locator('[data-destination="provider"]')).toHaveAttribute("data-permitted", "no");
});

test("a rival is recorded beside the item", async ({ page }) => {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  const created = await (
    await page.request.post(`/api/blueprints/${state.blueprint.id}/sources`, {
      data: { title: "Rival note", text: "Reviewer minutes fell in week six.", share_scope: "private" },
    })
  ).json();
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-review").click();
  await page.locator("#drawer-kind").selectOption("source");
  await page.locator("#drawer-subject").selectOption(created.id);
  await page.locator("#drawer-actor").fill("Reviewer");
  await page.locator("#drawer-rival").fill("A quieter week explains the drop.");
  await page.locator("#drawer-distinguishing").fill("Compare the same weeks a year earlier.");
  await page.locator("#drawer-record-rival").click();
  await expect(page.locator("#drawer-rivals")).toContainText("A quieter week explains the drop.");
});
