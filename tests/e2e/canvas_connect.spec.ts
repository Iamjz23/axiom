/**
 * Canvas connection editing must actually persist — and be removable without the graph.
 *
 * Two defects this replaces:
 *
 * 1. `onConnect` sent no `edge_id` and used the relation "relates_to", which is not in
 *    the contract's enum. Every drag failed validation with a 422, so the feature was
 *    100% dead while the component read as though it worked.
 * 2. Deleting a relationship was possible ONLY by selecting an edge on the canvas and
 *    pressing Delete. The M1.6 gate says to fail on an inaccessible graph-only action,
 *    so removal now lives on the inspector's relationship rows as well.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

type Node = { node_id: string; title: string; parent_id: string | null };
type Edge = { edge_id: string; from_node_id: string; to_node_id: string; revision: number };
type Branch = { branch: { branch_id: string }; nodes: Node[]; edges: Edge[] };

async function snap(page: Page, id: string): Promise<Branch> {
  const r = await page.request.get(`/v1/notebooks/${id}/snapshot`);
  return ((await r.json()) as { branches: Branch[] }).branches[0]!;
}

/** Two parentless objects the canvas is guaranteed to draw, so a drag can connect them. */
async function twoRoots(page: Page, id: string, csrf: string, branchId: string) {
  for (const title of ["Alpha root", "Bravo root"]) {
    await page.request.post(`/v1/notebooks/${id}/commands`, {
      headers: { "X-CSRF-Token": csrf },
      data: {
        schema_version: 1,
        command_id: crypto.randomUUID(),
        branch_id: branchId,
        operations: [{
          kind: "create_node",
          node_id: crypto.randomUUID(),
          node_type: "concept",
          title,
          epistemic_status: "assumption",
        }],
      },
    });
  }
  return (await snap(page, id)).nodes.filter((n) => n.title.endsWith("root"));
}

test("dragging between two objects creates a persisted relationship", async ({ page, alice }) => {
  await page.goto("/");
  await page.locator("#topic-input").fill(`Connect ${Date.now()}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  const branchId = (await snap(page, id)).branch.branch_id;

  const roots = await twoRoots(page, id, alice.csrf, branchId);
  expect(roots.length, "need two root objects to connect").toBe(2);

  await page.reload();
  await page.getByRole("button", { name: "Canvas", exact: true }).click();
  await expect(page.locator(".canvas-frame")).toBeVisible();

  const before = (await snap(page, id)).edges.length;

  // Drag from one node's connection handle to the other's. React Flow renders the
  // draggable handles as .react-flow__handle, so aiming at the node's edge is not
  // enough — the pointer must start on the handle itself.
  const source = page.locator(`.canvas-node-${roots[0]!.node_id}`);
  const target = page.locator(`.canvas-node-${roots[1]!.node_id}`);
  const fromHandle = source.locator(".react-flow__handle").last();
  const toHandle = target.locator(".react-flow__handle").first();
  const from = (await fromHandle.boundingBox())!;
  const to = (await toHandle.boundingBox())!;

  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 20 });
  await page.mouse.up();

  // The relationship must reach the server, not merely appear on screen.
  await expect
    .poll(async () => (await snap(page, id)).edges.length, { timeout: 20_000 })
    .toBe(before + 1);

  const after = await snap(page, id);
  const created = after.edges.find(
    (e) => e.from_node_id === roots[0]!.node_id && e.to_node_id === roots[1]!.node_id,
  );
  expect(created, "the drawn connection is not in the stored edges").toBeTruthy();

  // No error banner: the 422 that used to fire on every drag must be gone.
  await expect(page.locator(".banner.danger")).toHaveCount(0);

  // And the relationship is removable from the inspector, with the keyboard, which
  // is what makes it not a graph-only action.
  await page.getByRole("button", { name: "Outline", exact: true }).click();
  await page.locator(`[data-node-id="${roots[0]!.node_id}"]`).click();
  const remove = page.getByRole("button", { name: /Remove the .* relationship/ }).first();
  await expect(remove).toBeVisible({ timeout: 10_000 });
  await remove.focus();
  await expect(remove).toBeFocused();
  await page.keyboard.press("Enter");

  await expect
    .poll(async () => (await snap(page, id)).edges.length, { timeout: 20_000 })
    .toBe(before);
});
