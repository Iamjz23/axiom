/**
 * M1.2 — author the notebook by hand.
 *
 * A person must be able to add, rename and connect objects without a model run.
 * This drives the real editor against the real writer, so a regression in either
 * the form or the command envelope fails here rather than in a demo.
 */
import { test, expect } from "./fixtures";

async function openNotebook(page: import("@playwright/test").Page, label: string) {
  await page.goto("/");
  await page.locator("#topic-input").fill(`Editing ${label}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  return new URL(page.url()).pathname.split("/").pop()!;
}

/** Read committed state straight from the API, not from the UI's optimism. */
async function committed(page: import("@playwright/test").Page, id: string) {
  const response = await page.request.get(`/v1/notebooks/${id}/snapshot`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()).branches[0] as {
    nodes: Array<{
      node_id: string; title: string; body: string; revision: number;
      actor_kind: string; epistemic_status: string; parent_id?: string;
    }>;
    edges: Array<{ from_node_id: string; to_node_id: string; relation: string }>;
  };
}

test("a human adds a note, renames it, and connects it", async ({ page, alice }) => {
  const id = await openNotebook(page, `author ${Date.now()}`);

  // Add — available even on an empty notebook, which had no editor before.
  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".node-editor input[type='text']").fill("Who signs off a rescue?");
  await page.getByRole("button", { name: "Add", exact: true }).click();

  await expect
    .poll(async () => (await committed(page, id)).nodes.map((n) => n.title),
          { timeout: 15_000 })
    .toContain("Who signs off a rescue?");

  let branch = await committed(page, id);
  const note = branch.nodes.find((n) => n.title === "Who signs off a rescue?")!;
  // Human authorship and honest uncertainty, not a fabricated "verified".
  expect(note.actor_kind).toBe("owner");
  expect(note.epistemic_status).toBe("unknown");

  // Rename it, with the node selected so the edit targets the right object.
  await page.locator(`[data-node-id="${note.node_id}"]`).click();
  await page.getByRole("button", { name: "Edit object" }).click();
  await page.locator(".node-editor input[type='text']").fill("Who authorises a rescue?");
  await page.getByRole("button", { name: "Save changes" }).click();

  await expect
    .poll(async () => (await committed(page, id)).nodes
      .find((n) => n.node_id === note.node_id)?.title, { timeout: 15_000 })
    .toBe("Who authorises a rescue?");
  branch = await committed(page, id);
  const renamed = branch.nodes.find((n) => n.node_id === note.node_id)!;
  expect(renamed.revision).toBeGreaterThan(note.revision);

  // Connect: a second object, then a typed relationship between them.
  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".node-editor input[type='text']").fill("Completeness check");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect
    .poll(async () => (await committed(page, id)).nodes.map((n) => n.title),
          { timeout: 15_000 })
    .toContain("Completeness check");

  branch = await committed(page, id);
  const other = branch.nodes.find((n) => n.title === "Completeness check")!;
  // Connect from the object already selected (the renamed note), choosing the
  // other end from the form — no dependency on tree expansion order.
  await page.locator(`[data-node-id="${note.node_id}"]`).click();
  const selects = page.locator(".node-editor select");
  await selects.nth(0).selectOption("contradicts");
  await selects.nth(1).selectOption(other.node_id);
  // Scoped to the editor: the command bar also has a "Connect" action.
  await page.locator(".node-editor").getByRole("button", { name: "Connect", exact: true }).click();
  await expect
    .poll(async () => (await committed(page, id)).edges.map((e) => e.relation),
          { timeout: 15_000 })
    .toContain("contradicts");
  branch = await committed(page, id);
  const edge = branch.edges.find((e) => e.relation === "contradicts")!;
  // Direction is preserved: the selected object is the source of the relation.
  expect(edge.from_node_id).toBe(note.node_id);
  expect(edge.to_node_id).toBe(other.node_id);
});

test("nesting uses the outline, not a typed edge", async ({ page, alice }) => {
  const id = await openNotebook(page, `nest ${Date.now()}`);

  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".node-editor input[type='text']").fill("Parent step");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect
    .poll(async () => (await committed(page, id)).nodes.map((n) => n.title),
          { timeout: 15_000 })
    .toContain("Parent step");

  const branch = await committed(page, id);
  const parent = branch.nodes.find((n) => n.title === "Parent step")!;
  await page.locator(`[data-node-id="${parent.node_id}"]`).click();

  // Adding while a node is selected nests it under that node.
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.locator(".node-editor")).toContainText("nested under");
  await page.locator(".node-editor input[type='text']").fill("Child step");
  await page.getByRole("button", { name: "Add", exact: true }).click();

  await expect
    .poll(async () => (await committed(page, id)).nodes
      .find((n) => n.title === "Child step")?.parent_id, { timeout: 15_000 })
    .toBe(parent.node_id);

  // Containment did not become an edge, so the tree has one source of truth.
  const after = await committed(page, id);
  expect(after.edges.map((e) => e.relation)).not.toContain("contains");
  // And the relation picker never offers it.
  await page.locator(`[data-node-id="${parent.node_id}"]`).click();
  const options = await page.locator(".node-editor select").nth(0).locator("option").allInnerTexts();
  expect(options.map((o) => o.trim())).not.toContain("contains");
});
