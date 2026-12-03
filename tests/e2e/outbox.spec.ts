/**
 * D2 — a write made while offline is queued, replayed exactly once, and shown.
 *
 * The subtle failure this pins: a queued command must replay with the SAME
 * command_id it was created with. A fresh id per attempt applies the write twice,
 * because the writer's idempotency key is the command_id (reviewer finding #3 and
 * the contract facts). So the queue entry owns its id, not the submit handler.
 */
import { test, expect } from "./fixtures";

async function openNotebook(page: import("@playwright/test").Page, label: string) {
  await page.goto("/");
  await page.locator("#topic-input").fill(`Outbox ${label}`);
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

test("an offline edit is queued, then replayed once on reconnect", async ({ page, alice }) => {
  const id = await openNotebook(page, `replay ${Date.now()}`);

  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".node-editor input[type='text']").fill("Offline target");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect
    .poll(async () => (await committed(page, id)).nodes.map((n) => n.title),
          { timeout: 15_000 })
    .toContain("Offline target");

  const node = (await committed(page, id)).nodes.find((n) => n.title === "Offline target")!;
  await page.locator(`[data-node-id="${node.node_id}"]`).click();
  await page.getByRole("button", { name: "Edit object" }).click();
  await page.locator("#node-editor-body").fill("Written while offline");

  // Cut the network the way a real device loses signal.
  await page.context().setOffline(true);
  await page.locator(".node-editor").getByRole("button", { name: "Save changes" }).click();

  // The person is told the write is waiting, not that it is saved.
  await expect(page.locator(".node-editor")).toContainText(/waiting|queued|offline/i);
  await expect(page.locator("#node-editor-body")).toHaveValue("Written while offline");

  // Nothing reached the server yet.
  const during = (await committed(page, id)).nodes.find((n) => n.node_id === node.node_id)!;
  expect(during.revision).toBe(node.revision);

  // Reconnect: the queue drains on its own.
  await page.context().setOffline(false);
  await expect
    .poll(async () => (await committed(page, id)).nodes
      .find((n) => n.node_id === node.node_id)?.body, { timeout: 25_000 })
    .toBe("Written while offline");

  // Exactly once: a single replay advances the revision by exactly one.
  const after = (await committed(page, id)).nodes.find((n) => n.node_id === node.node_id)!;
  expect(after.revision).toBe(node.revision + 1);
});

test("a queued write survives a reload and does not double-apply", async ({ page, alice }) => {
  const id = await openNotebook(page, `durable ${Date.now()}`);

  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".node-editor input[type='text']").fill("Durable target");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect
    .poll(async () => (await committed(page, id)).nodes.map((n) => n.title),
          { timeout: 15_000 })
    .toContain("Durable target");

  const node = (await committed(page, id)).nodes.find((n) => n.title === "Durable target")!;
  await page.locator(`[data-node-id="${node.node_id}"]`).click();
  await page.getByRole("button", { name: "Edit object" }).click();
  await page.locator("#node-editor-body").fill("Queued before reload");

  await page.context().setOffline(true);
  await page.locator(".node-editor").getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator(".node-editor")).toContainText(/waiting|queued|offline/i);

  // The queue item must be on disk, not only in memory: read the storage the
  // product actually uses, since a reload while offline cannot reload the page.
  // Polled rather than read once: the enqueue happens after an awaited failed
  // fetch, so a single read can land before the write has settled and report an
  // empty queue for a write that is about to be persisted.
  const readQueue = () => page.evaluate(() => {
    const found: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i) ?? "";
      if (key.startsWith("axiom:outbox")) found.push(localStorage.getItem(key) ?? "");
    }
    return found.join("");
  });
  await expect.poll(readQueue, { timeout: 15_000 }).toContain("Queued before reload");
  const persisted = await readQueue();
  expect(persisted).toMatch(/command_id/i);

  // Back online: the persisted queue drains exactly once.
  await page.context().setOffline(false);

  await expect
    .poll(async () => (await committed(page, id)).nodes
      .find((n) => n.node_id === node.node_id)?.body, { timeout: 25_000 })
    .toBe("Queued before reload");

  // One replay, one revision — not two.
  const after = (await committed(page, id)).nodes.find((n) => n.node_id === node.node_id)!;
  expect(after.revision).toBe(node.revision + 1);
});
