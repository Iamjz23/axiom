import { visitProof } from "./proof";
import { expect, test, type Page } from "@playwright/test";
import { openSeed } from "./open";

type SavedGraph = {
  schema_version: number;
  nodes: Array<{ id: string; data: { family: string; title: string; [key: string]: unknown } }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
    sourceHandle?: string | null;
    targetHandle?: string | null;
    relation: string;
    contextLabel?: string | null;
  }>;
};

async function savedGraph(page: Page): Promise<SavedGraph> {
  return page.evaluate(async () => {
    const state = await (await fetch("/api/state")).json();
    const branch = await (await fetch("/api/branches/" + state.branch.id)).json();
    return branch.graph;
  });
}

/** Ids vary by gesture; compare the saved content with ids kept as the stable key. */
function normalised(graph: SavedGraph): string {
  const nodes = graph.nodes
    .map((node) => ({
      id: node.id,
      family: node.data.family,
      title: node.data.title,
      requestedUnits: node.data.requestedUnits ?? null,
      activeSeconds: node.data.activeSeconds ?? null,
    }))
    .sort((left, right) => left.id.localeCompare(right.id));
  const edges = graph.edges
    .map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: edge.sourceHandle ?? null,
      targetHandle: edge.targetHandle ?? null,
      relation: edge.relation,
      contextLabel: edge.contextLabel ?? null,
    }))
    .sort((left, right) => left.id.localeCompare(right.id));
  return JSON.stringify({ schema_version: graph.schema_version, nodes, edges });
}

function handle(page: Page, nodeId: string, handleId: string) {
  return page.locator(
    `.react-flow__node[data-id="${nodeId}"] .react-flow__handle[data-handleid="${handleId}"]`,
  );
}

async function waitSaved(page: Page) {
  await expect(page.locator("#save-state")).toHaveText("Saved");
}

async function removeDemandWireByKeyboard(page: Page) {
  const remove = page.locator("#delete-flow-demand-print");
  await remove.focus();
  await page.keyboard.press("Enter");
  await waitSaved(page);
}

test("drag, click-click and the form save the same branch graph, with one undo", async ({
  page,
}) => {
  const graphs: Record<string, string> = {};

  for (const mode of ["drag", "click", "form"] as const) {
    await openSeed(page);
    await page.locator("#delete-flow-demand-print").click();
    await waitSaved(page);

    if (mode === "drag") {
      const source = await handle(page, "demand", "volume_out").boundingBox();
      const target = await handle(page, "print", "volume_in").boundingBox();
      expect(source).not.toBeNull();
      expect(target).not.toBeNull();
      await page.mouse.move(source!.x + source!.width / 2, source!.y + source!.height / 2);
      await page.mouse.down();
      await page.mouse.move(target!.x + target!.width / 2, target!.y + target!.height / 2, {
        steps: 12,
      });
      await page.mouse.up();
    } else if (mode === "click") {
      await handle(page, "demand", "volume_out").click();
      await expect(page.locator("#pending-connection")).toBeVisible();
      await handle(page, "print", "volume_in").click();
    } else {
      await page.selectOption("#connect-source", "demand");
      await page.selectOption("#connect-relation", "flows_to");
      await page.selectOption("#connect-target", "print");
      await page.locator("#connect-button").click();
    }

    await expect(page.locator("#select-wire-flows_to-demand-print")).toHaveCount(1);
    await waitSaved(page);
    graphs[mode] = normalised(await savedGraph(page));

    if (mode === "form") {
      // One gesture is one history entry: the wire disappears on one undo and
      // returns on one redo; a reload reads the same saved graph.
      await page.locator("#undo-edit").click();
      await expect(page.locator("#select-wire-flows_to-demand-print")).toHaveCount(0);
      await waitSaved(page);
      await page.locator("#redo-edit").click();
      await expect(page.locator("#select-wire-flows_to-demand-print")).toHaveCount(1);
      await waitSaved(page);
      expect(normalised(await savedGraph(page))).toBe(graphs.form);
      await page.reload();
      await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
      await waitSaved(page);
      expect(normalised(await savedGraph(page))).toBe(graphs.form);
    }
  }

  expect(graphs.drag).toBe(graphs.click);
  expect(graphs.click).toBe(graphs.form);
});

test("a keyboard connection announces start, result and cancellation", async ({ page }) => {
  await openSeed(page);
  await removeDemandWireByKeyboard(page);

  const source = handle(page, "demand", "volume_out");
  await source.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#pending-connection")).toBeVisible();
  await expect(page.locator("#result-announcement")).toContainText("Connecting from");

  const target = handle(page, "print", "volume_in");
  await target.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#pending-connection")).toHaveCount(0);
  await expect(page.locator("#select-wire-flows_to-demand-print")).toHaveCount(1);
  await expect(page.locator("#result-announcement")).toContainText("Connected");

  // A mismatch names both ends, the incompatibility and the legal next move.
  await page.locator("#delete-wire-flows_to-demand-print").click();
  await waitSaved(page);
  await source.focus();
  await page.keyboard.press("Enter");
  await handle(page, "operator-pool", "context_in").click();
  await expect(page.locator("#connect-error")).toContainText("Cannot connect");
  await expect(page.locator("#connect-error")).toContainText("Next:");
  await expect(page.locator("#connect-error")).toContainText("Shelf-label orders");
  await expect(page.locator("#connect-error")).toContainText("Operator time");

  // Escape cancels without saving, and says so once.
  await source.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#pending-connection")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#pending-connection")).toHaveCount(0);
  await expect(page.locator("#result-announcement")).toContainText("cancelled");
  await expect(page.locator("#select-wire-flows_to-demand-print")).toHaveCount(0);
});

test("the pin menu offers only the legal targets, and the wire menu previews a process or split", async ({
  page,
}) => {
  await openSeed(page);
  await removeDemandWireByKeyboard(page);

  await handle(page, "demand", "volume_out").click();
  await expect(page.locator("#pending-connection")).toBeVisible();
  await expect(page.locator("#pin-legal-targets button")).toHaveCount(1);
  await expect(page.locator("#pin-legal-targets")).toContainText("Print labels");
  await expect(page.locator("#pin-legal-targets")).not.toContainText("Operator time");
  await expect(page.locator("#pin-legal-targets")).not.toContainText("Proof approval");
  await expect(page.locator("#pin-legal-targets")).not.toContainText("Challenge the bottleneck");
  await page.locator("#legal-target-print").click();
  await expect(page.locator("#select-wire-flows_to-demand-print")).toHaveCount(1);

  // The wire's "+" previews the exact rewire and commits it as one transaction.
  await page.locator("#insert-edge-wire-flows_to-demand-print").click();
  await expect(page.locator("#insert-menu")).toBeVisible();
  await expect(page.locator("#insert-preview")).toContainText("Before");
  await expect(page.locator("#insert-preview")).toContainText("After");
  await page.locator("#insert-process").click();
  await expect(page.locator("#insert-preview")).toContainText("New step 1");
  await page.locator("#insert-apply").click();
  await expect(page.getByRole("article", { name: /Process: New step 1/ })).toBeVisible();
  await expect(page.locator("#select-flow-add-step-1")).toHaveCount(1);
  await expect(page.locator("#select-flow-add-out-step-1")).toHaveCount(1);
  await expect(page.locator("#select-wire-flows_to-demand-print")).toHaveCount(0);

  // One undo restores the one wire and removes the inserted step.
  await page.locator("#undo-edit").click();
  await expect(page.getByRole("article", { name: /Process: New step 1/ })).toHaveCount(0);
  await expect(page.locator("#select-wire-flows_to-demand-print")).toHaveCount(1);
});

test("a split inserts both arms in one undo, and a second split is refused", async ({ page }) => {
  await openSeed(page);
  await page.locator("#fork-name").fill("Gestures split");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await waitSaved(page);

  await page.locator("#insert-edge-flow-demand-print").click();
  await expect(page.locator("#insert-split")).toBeEnabled();
  await page.locator("#insert-split").click();
  await expect(page.locator("#insert-preview")).toContainText("Exception path");
  await page.locator("#insert-apply").click();
  await expect(page.getByRole("article", { name: /Split: Route by receipt match/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /Process: Exception path/ })).toBeVisible();
  await waitSaved(page);

  // A second split is not offered where the one-split grammar refuses it: the
  // standard arm already ends at a process step.
  await page.locator("#insert-edge-flow-add-out-split-1").click();
  await expect(page.locator("#insert-split")).toBeDisabled();
  await expect(page.locator("#insert-split-reason")).toContainText("one split");
  await page.locator("#insert-cancel").click();

  await page.locator("#undo-edit").click();
  await expect(page.getByRole("article", { name: /Split: Route by receipt match/ })).toHaveCount(0);
  await expect(page.getByRole("article", { name: /Process: Exception path/ })).toHaveCount(0);
  await expect(page.locator("#select-flow-demand-print")).toHaveCount(1);
});

test("M3.3: a reopened split takes one more reviewer minute and still names the held case", async ({
  page,
}) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#pack-ap-routed").count())) {
    await page.locator("#open-library").click();
    await expect(page.locator("#library-panel")).toBeVisible();
  }
  await page.locator("#pack-ap-routed").click();
  await expect(page.locator("#feasible-units")).toHaveText("8 released");

  // Reopen the split: the saved schema-2 board still has both arms.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.getByRole("article", { name: /Split: Route by receipt match/ })).toBeVisible();
  await waitSaved(page);

  // One minute more reviewer capacity: 19 becomes 20.
  await page.getByRole("article", { name: /Constraint: Reviewer minutes/ }).click();
  await expect(page.locator("#field-available-minutes")).toHaveValue("19");
  await page.locator("#field-available-minutes").fill("20");
  await page.locator("#field-available-minutes").press("Tab");
  await waitSaved(page);

  // The Work layer's exception count opens the case set, which still names the
  // held case by key and outcome.
  await page.locator("#layer-work").click();
  await expect(page.locator("#route-count-apr-apr-flow-split-exception")).toBeVisible();
  await page.locator("#route-count-apr-apr-flow-split-exception").click();
  await expect(page.locator("#route-case-set")).toContainText("EXC-2061");
  await expect(page.locator("#route-case-set")).toContainText("held");
  await expect(page.locator("#route-authorized")).toContainText("released");
  await expect(page.locator("#route-authorized")).toContainText("held");
});
