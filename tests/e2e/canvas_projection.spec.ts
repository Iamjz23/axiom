/**
 * M1.4 — the notebook projected onto the desktop canvas.
 *
 * The gate, in the plan's own words: select the same object from the outline and
 * the canvas, then pin and drag it, expand a neighbour and reload. Its ID, parent,
 * outline order, evidence links and pinned coordinates survive. Assert a new
 * branch does not pan the current viewport or displace the pinned object.
 *
 * Each assertion below maps to one clause of that sentence, so a failure names
 * which promise broke rather than "the canvas looks wrong".
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

async function openNotebook(page: Page, label: string) {
  await page.goto("/");
  await page.locator("#topic-input").fill(`Canvas ${label} ${Date.now()}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  // Drafting a blueprint gives the canvas real nodes and typed edges to project.
  await page.getByRole("button", { name: /draft/i }).first().click();
  await expect
    .poll(async () => {
      const r = await page.request.get(`/v1/notebooks/${id}/snapshot`);
      return (await r.json()).branches[0].nodes.length;
    }, { timeout: 60_000 })
    .toBeGreaterThan(3);
  return id;
}


type SnapshotNode = { node_id: string; title: string; parent_id: string | null };
type LayoutRow = { node_id: string; pinned: boolean; x: number; y: number };
type Snapshot = { nodes: SnapshotNode[]; layouts: LayoutRow[] };
type BranchHeader = { branch: { branch_id: string; name: string } };
type FullSnapshot = { seq: number; branches: Array<BranchHeader & Snapshot> };

/**
 * A node the canvas is guaranteed to draw: the outline walk starts at the roots,
 * so a node whose parent is collapsed is legitimately absent from the projection.
 */
function visibleRoot(branch: Snapshot) {
  // `nodes` arrives sorted by outline order, which is exactly what the canvas
  // walks, so the first parentless entry is the top of the projection.
  const root = branch.nodes.find((n) => (n.parent_id ?? null) === null);
  if (!root) throw new Error("the drafted branch has no root node");
  return root;
}

function layoutFor(branch: Snapshot, nodeId: string): LayoutRow | undefined {
  return branch.layouts.find((row) => row.node_id === nodeId);
}

async function snapshot(page: Page, id: string): Promise<Snapshot> {
  const r = await page.request.get(`/v1/notebooks/${id}/snapshot`);
  return (await r.json()).branches[0] as Snapshot;
}

async function fullSnapshot(page: Page, id: string): Promise<FullSnapshot> {
  const r = await page.request.get(`/v1/notebooks/${id}/snapshot`);
  return (await r.json()) as FullSnapshot;
}

/** Switch the workspace to its canvas projection. */
async function showCanvas(page: Page) {
  await page.getByRole("button", { name: "Canvas" }).click();
  await expect(page.locator(".canvas-frame")).toBeVisible();
}

test("selecting an object in the canvas selects the same object in the outline", async ({ page, alice }) => {
  const id = await openNotebook(page, "select");
  const branch = await snapshot(page, id);
  const node = visibleRoot(branch);
  await showCanvas(page);

  // Click the canvas node by its title text, which is what a user sees.
  const canvasNode = page.locator(`.canvas-node-${node.node_id}`);
  await canvasNode.click();

  // The outline row for that same node id must now be the selected one.
  const row = page.locator(`[data-node-id="${node.node_id}"]`);
  await expect(row).toHaveAttribute("aria-selected", "true");
});

test("drag and pin survive a reload with identity, parent and outline order intact", async ({ page, alice }) => {
  const id = await openNotebook(page, "pin");
  const before = await snapshot(page, id);
  const node = visibleRoot(before);
  const orderBefore = before.nodes.map((n) => n.node_id);
  await showCanvas(page);

  const canvasNode = page.locator(`.canvas-node-${node.node_id}`);
  await canvasNode.click();
  await page.getByRole("button", { name: "Pin in place" }).click();
  await expect(page.getByRole("button", { name: "Unpin" })).toBeVisible();

  // A row may not exist yet: pinning alone does not necessarily persist a coordinate,
  // so the baseline is "absent" rather than a number. Capturing it before the drag is
  // what lets the assertion below prove the gesture wrote something new.
  // Wait for the pin round-trip to land before reading a baseline: clicking Pin
  // dispatches an async command, so sampling the snapshot immediately races it and
  // the row legitimately does not exist yet.
  await expect
    .poll(async () => (await snapshot(page, id)).layouts
      .find((r) => r.node_id === node.node_id)?.pinned ?? false, { timeout: 20_000 })
    .toBe(true);

  const beforeDragRow = (await snapshot(page, id)).layouts
    .find((r) => r.node_id === node.node_id);
  expect(beforeDragRow, "pinning must store a layout row before the drag").toBeTruthy();

  // Actually DRAG the object, which the gate names ("pin and drag it"). Without a
  // real drag the stored coordinates only ever came from the layout pass, so a
  // broken drag-persist path would still pass.
  //
  // The box is re-read immediately before pressing because layout runs in a Web
  // Worker: the node can still be moving when the first frame paints, and mouse.move
  // at a stale coordinate presses empty canvas — Playwright does not error, the drag
  // simply never happens. That produced a 1-in-6 failure: no write, then a 20s poll.
  // Anchoring the press on a hover keeps Playwright's own actionability checks in the
  // loop (it waits for the element to be stable), so the press lands on the node.
  await canvasNode.hover();
  const box = (await canvasNode.boundingBox())!;
  expect(box.width, "the node must have real size for the drag to land").toBeGreaterThan(20);
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  // A pause between press and move: React Flow only persists a position change whose
  // `dragging` flag is false, which requires it to have seen the gesture BEGIN before
  // the move. A synthetic down→move→up in one burst occasionally arrives as a single
  // unstarted move, so nothing is persisted and the coordinate stays at the pin's 0,0.
  // That was the 1-in-6 failure: no write at all, then a 20s poll timing out.
  await page.waitForTimeout(120);
  await page.mouse.move(startX + 8, startY + 5, { steps: 4 });
  await page.mouse.move(startX + 70, startY + 40, { steps: 20 });
  await page.waitForTimeout(120);
  await page.mouse.up();

  // Pin is a server-side layout row: it must still be there after the drag, and its
  // coordinate must be the one the drag produced rather than the layout default.
  await expect
    .poll(async () => (await snapshot(page, id)).layouts
      .find((r) => r.node_id === node.node_id)?.pinned ?? false, { timeout: 20_000 })
    .toBe(true);

  // Let the drag's own write settle, then record where the user put it. The drag must
  // have CHANGED the coordinate: if it did not, this test would pass on a canvas that
  // never persisted a gesture.
  //
  // Poll rather than sleep: the drag dispatches an async command, and a fixed wait that
  // is generous on an idle machine is too short under a full gate run (52 specs in
  // parallel against one API). This exact assertion failed once in a gate and passed
  // three times alone — a sleep sized for the quiet case, not the loaded one.
  await expect
    .poll(async () => {
      const row = (await snapshot(page, id)).layouts
        .find((r) => r.node_id === node.node_id);
      if (!row) return "missing";
      return `${row.x},${row.y}`;
    }, { timeout: 20_000 })
    .not.toBe(`${beforeDragRow!.x},${beforeDragRow!.y}`);

  const afterDrag = (await snapshot(page, id)).layouts
    .find((r) => r.node_id === node.node_id)!;
  const pinnedRow = afterDrag;

  await page.reload();
  await showCanvas(page);

  // Identity, parent and outline order are semantic and must be untouched by a
  // visual operation.
  const after = await snapshot(page, id);
  expect(after.nodes.map((n) => n.node_id)).toEqual(orderBefore);
  expect(after.nodes.find((n) => n.node_id === node.node_id)!.parent_id)
    .toBe(node.parent_id);

  // And the pinned coordinate is exactly what the server holds.
  const afterRow = layoutFor(after, node.node_id)!;
  expect(afterRow.pinned).toBe(true);
  expect({ x: afterRow.x, y: afterRow.y }).toEqual({ x: pinnedRow.x, y: pinnedRow.y });

  // Visually: the insets ring and the "Unpin" affordance both came back.
  await page.locator(`.canvas-node-${node.node_id}`).click();
  await expect(page.getByRole("button", { name: "Unpin" })).toBeVisible();
});

test("a new branch does not pan the viewport or displace the pinned object", async ({ page, alice }) => {
  const csrf = alice.csrf;
  const id = await openNotebook(page, "viewport");
  const before = await snapshot(page, id);
  const node = visibleRoot(before);
  await showCanvas(page);

  // Pin the object, then move the camera somewhere distinctive.
  await page.locator(`.canvas-node-${node.node_id}`).click();
  await page.getByRole("button", { name: "Pin in place" }).click();
  await expect(page.getByRole("button", { name: "Unpin" })).toBeVisible();

  // Move the camera somewhere distinctive so a re-fit would be obvious. Start
  // from an empty corner: dragging over the node itself would move the object,
  // and this test would then be measuring the wrong thing.
  const pane = page.locator(".react-flow__pane");
  const box = (await pane.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + box.height - 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 40 + 150, box.y + box.height - 40 - 80, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(400); // let onMoveEnd persist

  // The key includes the notebook: device and view ids are minted once per browser
  // and never rotated, so a key without the notebook meant every notebook shared
  // one camera.
  const readCamera = (notebookId: string) => page.evaluate((nb) => {
    const device = localStorage.getItem("axiom.device_id");
    const view = localStorage.getItem("axiom.view_id");
    return JSON.parse(localStorage.getItem(`axiom.camera.${nb}.${device}.${view}`) ?? "null");
  }, notebookId);

  const cameraBefore = await readCamera(id);
  expect(cameraBefore, "the camera should be recorded on move-end").not.toBeNull();
  // The camera must actually have moved, or "did not pan" would pass trivially.
  expect(cameraBefore.x !== 0 || cameraBefore.y !== 0).toBe(true);

  // Let any queued position write settle before this becomes the baseline.
  await page.waitForTimeout(500);
  const pinnedBefore = layoutFor(await snapshot(page, id), node.node_id)!;

  // Fork a branch — the "new branch" the gate names. This goes through the API
  // directly and the assertion below is unconditional: an earlier revision
  // skipped the whole check when a Fork button was absent, which made the claim
  // untested on exactly the builds that could not fork.
  // Fork a branch — the "new branch" the gate names. Unconditional: an earlier
  // `if (await forkButton.count())` guard let the whole clause pass while asserting
  // nothing whenever the control regressed.
  const beforeFork = await fullSnapshot(page, id);
  const forkResponse = await page.request.post(`/v1/notebooks/${id}/branches`, {
    headers: { "X-CSRF-Token": csrf },
    data: {
      branch_id: beforeFork.branches[0]!.branch.branch_id,
      new_branch_id: crypto.randomUUID(),
      name: `fork ${Date.now()}`,
      // Fork at the CURRENT head, not at 0: base_seq 0 means "before anything
      // happened", so nothing — not even layouts — would be inherited and the test
      // would be asserting on an empty fork.
      base_seq: beforeFork.seq,
      command_id: crypto.randomUUID(),
    },
  });
  expect(forkResponse.ok(), `fork failed: ${forkResponse.status()} ${await forkResponse.text()}`)
    .toBe(true);
  const forkResponseJson = (await forkResponse.json()) as {
    new_branch_id: string; seq?: number;
  };
  await expect
    .poll(async () => (await fullSnapshot(page, id)).branches.length, { timeout: 25_000 })
    .toBeGreaterThan(1);

  // The pinned object must not have moved in the parent.
  const pinnedAfter = layoutFor(await snapshot(page, id), node.node_id)!;
  expect({ x: pinnedAfter.x, y: pinnedAfter.y }).toEqual({ x: pinnedBefore.x, y: pinnedBefore.y });

  // And the FORK must carry the pin too. Layout rows are branch-scoped, so a fork
  // that copies nodes but not layouts starts with no coordinates — the pinned object
  // arrives unpinned and elsewhere. Reading branches[0] (the parent, ordered by
  // creation) could never see that, which is how this shipped broken.
  const forked = await fullSnapshot(page, id);
  const forkBranch = forked.branches.find(
    (b) => b.branch.branch_id === (forkResponseJson as { new_branch_id: string }).new_branch_id,
  );
  expect(forkBranch, "the fork is not in the snapshot").toBeTruthy();
  const forkRow = forkBranch!.layouts.find((r) => r.node_id === node.node_id);
  expect(forkRow, "the fork inherited no layout row for the pinned object").toBeTruthy();
  expect(forkRow!.pinned, "the pinned object arrived unpinned in the fork").toBe(true);
  expect({ x: forkRow!.x, y: forkRow!.y }).toEqual({ x: pinnedBefore.x, y: pinnedBefore.y });

  // And the camera must be exactly where the user left it, not re-fitted.
  expect(await readCamera(id)).toEqual(cameraBefore);
});

test("the canvas reports what it is showing and keeps grouping visual", async ({ page, alice }) => {
  const id = await openNotebook(page, "group");
  const before = await snapshot(page, id);
  const node = visibleRoot(before);
  await showCanvas(page);

  // The toolbar states the visible count, so the projection is never a mystery.
  await expect(page.locator(".canvas-toolbar")).toContainText(/visible of/);

  // Select the node, then wait for the action to become enabled. The group button is
  // disabled until the selection reaches React, so clicking straight after the canvas
  // click can land while it is still disabled — which passed in isolation and failed
  // once in a full run.
  await page.locator(`.canvas-node-${node.node_id}`).click();
  const groupButton = page.getByRole("button", { name: "Group the selected object visually" });
  await expect(groupButton).toBeEnabled({ timeout: 10_000 });
  await groupButton.click();
  await expect(page.getByTestId("group-summary")).toContainText("not containment");

  // Grouping must not change containment on the server.
  const after = await snapshot(page, id);
  expect(after.nodes.find((n) => n.node_id === node.node_id)!.parent_id)
    .toBe(before.nodes.find((n) => n.node_id === node.node_id)!.parent_id);
});
