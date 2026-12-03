/**
 * M1 gate: "Same semantic objects can be created, arranged, saved and inspected on
 * desktop and phone."
 *
 * "Inspected" is one of the four verbs, and it is the one the product is actually
 * about: a claim you can challenge against an exact cited passage. No end-to-end spec
 * asserted it — the acceptance suite proves the API resolves citations exactly, but
 * nothing proved a reader can reach the quote in the interface, on either device.
 *
 * This attaches the Accounting packet (so there is something citable), reads the
 * citation through the inspector, and checks the same passage is reachable on a phone.
 */
import { test, expect } from "./fixtures";

type Citation = {
  passage_id?: string;
  quote?: string;
  char_start?: number;
  char_end?: number;
  rights?: string;
  stance?: string;
};
type Node = { node_id: string; title: string; citations?: Citation[] };
type Snapshot = {
  branches: Array<{ branch: { branch_id: string }; nodes: Node[] }>;
};

async function snap(page: import("@playwright/test").Page, id: string): Promise<Snapshot> {
  const r = await page.request.get(`/v1/notebooks/${id}/snapshot`);
  return (await r.json()) as Snapshot;
}

async function beginWithPacket(page: import("@playwright/test").Page, csrf: string) {
  await page.goto("/");
  await page.locator("#topic-input").fill("Accounting");
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  const packet = await page.request.post(`/v1/notebooks/${id}/sources/packet`, {
    headers: { "X-CSRF-Token": csrf },
    data: { packet: "accounting-reference-v1" },
  });
  expect(packet.ok(), `attach failed: ${packet.status()}`).toBe(true);

  // Draft from the attached evidence so at least one object carries a citation.
  await page.getByRole("button", { name: /Draft the starting outline/i }).click();
  await expect
    .poll(async () => (await snap(page, id)).branches[0]!.nodes.length, { timeout: 60_000 })
    .toBeGreaterThan(2);
  return id;
}

test("a cited claim can be inspected on desktop, and the same passage is readable on a phone", async ({ page, alice }) => {
  const id = await beginWithPacket(page, alice.csrf);

  // Find an object the server says carries evidence. A citation deliberately holds
  // only a passage id: the quote is resolved on demand so a citation can never drift
  // from the source it points at. This reads it the same way the UI does.
  const branch = (await snap(page, id)).branches[0]!;
  const cited = branch.nodes.find((n) => (n.citations?.length ?? 0) > 0);
  expect(
    cited,
    `no drafted object carries a citation; objects: ${JSON.stringify(
      branch.nodes.map((n) => n.title))}`,
  ).toBeTruthy();

  const branchId = (branch as unknown as { branch: { branch_id: string } }).branch.branch_id;
  const evidenceResponse = await page.request.get(
    `/v1/notebooks/${id}/nodes/${cited!.node_id}/evidence?branch=${branchId}`,
  );
  expect(evidenceResponse.ok(), `evidence lookup failed: ${evidenceResponse.status()}`).toBe(true);
  const evidence = (await evidenceResponse.json()) as {
    citations?: Array<{ quote?: string; char_start?: number; char_end?: number; rights?: string }>;
  };
  const resolved = evidence.citations?.[0];
  expect(resolved?.quote, "the resolved citation must carry its exact quote").toBeTruthy();

  // Desktop: open the object and read the quote in the Evidence tab. The cited
  // object may be nested under a collapsed branch, so expand the tree first — the
  // same keyboard gesture a reader uses rather than a private shortcut.
  for (let pass = 0; pass < 6; pass += 1) {
    if (await page.locator(`[data-node-id="${cited!.node_id}"]`).count()) break;
    await page.locator('.outline-row[tabindex="0"]').first().focus();
    await page.keyboard.press("Home");
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowDown");
    }
    await page.waitForTimeout(120);
  }

  const row = page.locator(`[data-node-id="${cited!.node_id}"]`);
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.click();
  await page.getByRole("tab", { name: "Evidence" }).click();

  const quote = resolved!.quote!.slice(0, 40);
  // The exact words must be on screen, not a paraphrase or a truncated stand-in.
  await expect(page.getByText(quote, { exact: false }).first())
    .toBeVisible({ timeout: 15_000 });

  // A locator and a rights label must accompany it: a quote with no address is not
  // checkable, and one with no rights label is not publishable. Scope to the passage
  // cards themselves — `.inspector` also matches the empty-state aside.
  const passage = page.locator(".card.passage").first();
  await expect(passage).toBeVisible({ timeout: 15_000 });
  await expect(passage).toContainText(/lines?\s+\d+/i);
  await expect(passage).toContainText(/permitted_|restricted/i);

  // Phone: the same passage must be reachable, not merely present on the desktop.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator(".workspace-bar")).toBeVisible({ timeout: 30_000 });

  const phoneRow = page.locator(`[data-node-id="${cited!.node_id}"]`);
  await phoneRow.click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible({ timeout: 15_000 });
  await sheet.getByRole("tab", { name: "Evidence" }).click();
  await expect(sheet.getByText(quote, { exact: false }).first())
    .toBeVisible({ timeout: 15_000 });
  await expect(sheet).toContainText(/lines?\s+\d+/i);
});
