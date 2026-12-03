/**
 * The Fork control: a branch must be creatable from the UI, not only the API.
 *
 * The M1.4 gate says "a new branch does not pan the current viewport", and M2.6's
 * build text requires forking in the journey — but the product had no way to fork
 * at all. A claim about what happens after forking is untestable on a build that
 * cannot fork, so this asserts the affordance and its effect.
 */
import { test, expect } from "./fixtures";

async function snap(page: import("@playwright/test").Page, id: string): Promise<Snapshot> {
  const r = await page.request.get(`/v1/notebooks/${id}/snapshot`);
  return (await r.json()) as Snapshot;
}

type Branch = {
  branch: { branch_id: string; name: string };
  nodes: Array<{ node_id: string }>;
};
type Snapshot = { branches: Branch[] };

test("the workspace can fork a branch from the UI, and the parent is untouched", async ({ page, alice }) => {
  await page.goto("/");
  await page.locator("#topic-input").fill(`Fork check ${Date.now()}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  const before = await snap(page, id);
  const parentId = before.branches[0]!.branch.branch_id;
  const parentNodes = before.branches[0]!.nodes.length;

  // The control exists, is keyboard reachable, and opens an inline field rather
  // than a browser prompt: a prompt cannot be driven reliably in an automated run
  // and is not screen-reader friendly.
  const fork = page.getByRole("button", { name: "Fork branch" });
  await expect(fork).toBeVisible();
  await fork.focus();
  await expect(fork).toBeFocused();
  await page.keyboard.press("Enter");

  const nameField = page.locator("#fork-name");
  await expect(nameField).toBeVisible();
  await expect(nameField).toBeFocused();
  await nameField.fill("Forked for review");
  await page.getByRole("button", { name: "Create fork" }).click();

  await expect
    .poll(async () => (await snap(page, id)).branches.length, { timeout: 25_000 })
    .toBe(2);

  const after = await snap(page, id);
  const names = after.branches.map((b) => b.branch.name);
  expect(names).toContain("Forked for review");

  // The parent branch is unchanged: a fork copies, it does not move.
  const parent = after.branches.find((b) => b.branch.branch_id === parentId)!;
  expect(parent.nodes.length).toBe(parentNodes);
});
