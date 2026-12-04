/**
 * M4.3 — the evidence inspector, on a real system, with the adversarial corpus.
 *
 * The acceptance suite proves the mechanism; this proves a reader can *reach* it.
 * The chain is the one the ticket names: a claim revised with support, a
 * contradiction and background; a mirror that must report its common origin; two
 * jurisdictions that must both be visible; a source's reported assertion that must
 * not be rendered as a verified observation.
 *
 * The setup is built through the API (packet attach, claim, evidence links) because
 * these fixtures exist to be inspected, not to be typed; the assertions are all
 * about what the interface shows.
 */
import { test, expect } from "./fixtures";

type Packet = {
  sources: Array<{ source_id: string; title: string; passages: string[] }>;
};

const WIRE_QUOTE = "still wait eleven days on";
const EU_QUOTE = "within thirty days of intake";

/** The first passage of `source` whose stored text contains `needle`. */
async function passageWith(
  page: import("@playwright/test").Page,
  notebookId: string,
  source: { passages: string[] },
  needle: string,
): Promise<string> {
  for (const passageId of source.passages) {
    const response = await page.request.get(
      `/v1/notebooks/${notebookId}/passages/${passageId}`);
    if (!response.ok()) continue;
    const body = (await response.json()) as { quote: string };
    if (body.quote.includes(needle)) return passageId;
  }
  throw new Error(`no passage contains ${needle}`);
}

async function setup(page: import("@playwright/test").Page, csrf: string) {
  await page.goto("/");
  await page.locator("#topic-input").fill("Accounting");
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  const packet = await page.request.post(`/v1/notebooks/${id}/sources/packet`, {
    headers: { "X-CSRF-Token": csrf },
    data: { schema_version: 1, packet: "grounding-adversarial-v1" },
  });
  expect(packet.ok(), `packet attach failed: ${packet.status()}`).toBe(true);
  const attached = (await packet.json()) as Packet;
  expect(attached.sources.length).toBe(5);

  const byTitle = (needle: string) =>
    attached.sources.find((s) => s.title.toLowerCase().includes(needle))!;
  const wireA = byTitle("northwire");
  const wireB = byTitle("southdaily");
  const regOn = byTitle("ontario");
  const regEu = byTitle("eu settlement");

  const snapshot = await (await page.request.get(`/v1/notebooks/${id}/snapshot`)).json();
  const branchId = snapshot.branches[0].branch.branch_id as string;

  const claimId = crypto.randomUUID();
  const created = await page.request.post(`/v1/notebooks/${id}/commands`, {
    headers: { "X-CSRF-Token": csrf },
    data: {
      schema_version: 1,
      command_id: crypto.randomUUID(),
      branch_id: branchId,
      operations: [{
        kind: "create_node",
        node_id: claimId,
        node_type: "claim",
        title: "The intake portal settles invoices in eleven days",
        body: "Distributors wait eleven days for the intake portal to settle an invoice.",
        // Deliberately an over-claim: the only support is a report, and the
        // inspector must say so rather than render it as an observation.
        epistemic_status: "verified_observation",
      }],
    },
  });
  expect(created.ok(), `claim create failed: ${created.status()}`).toBe(true);

  const links = await page.request.post(`/v1/notebooks/${id}/nodes/${claimId}/evidence`, {
    headers: { "X-CSRF-Token": csrf },
    data: {
      schema_version: 1,
      branch_id: branchId,
      claim_revision: 1,
      links: [
        { source_version_id: wireA.source_id,
          passage_id: await passageWith(page, id, wireA, WIRE_QUOTE),
          stance: "supports", observation_kind: "reported" },
        { source_version_id: wireB.source_id,
          passage_id: await passageWith(page, id, wireB, "still wait eleven days"),
          stance: "supports", observation_kind: "reported" },
        { source_version_id: regOn.source_id,
          passage_id: await passageWith(page, id, regOn, "eleven days of intake"),
          stance: "supports", observation_kind: "reported" },
        { source_version_id: regEu.source_id,
          passage_id: await passageWith(page, id, regEu, EU_QUOTE),
          stance: "contradicts", observation_kind: "reported" },
      ],
    },
  });
  expect(links.status(), await links.text()).toBe(201);

  return { id, branchId, claimId };
}

test("a reader can see a claim's span, its scope, its mirror and its dissent", async ({ page, alice }) => {
  const { id, claimId } = await setup(page, alice.csrf);

  // Open the claim through the outline, the way a reader reaches it.
  const row = page.locator(`[data-node-id="${claimId}"]`);
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.click();

  const inspector = page.locator(".inspector").first();
  await inspector.getByRole("tab", { name: "Evidence" }).click();

  // The exact words, with their address beside them.
  await expect(inspector.getByText(WIRE_QUOTE, { exact: false }).first())
    .toBeVisible({ timeout: 15_000 });
  const passage = inspector.locator(".card.passage").first();
  await expect(passage).toContainText(/lines?\s+\d+[–-]\d+/i);
  await expect(passage).toContainText(/chars \d+–\d+/);

  // The report is labelled as a report — not as our own observation.
  await expect(inspector.getByTestId("observation-kind").first())
    .toHaveText(/reported by a source/);

  // The status claims an observation, and the inspector refuses to hide that.
  await expect(inspector.getByTestId("promotion-warning")).toBeVisible();
  await expect(inspector.getByTestId("promotion-warning"))
    .toContainText(/reported assertion/i);

  // The mirror is reported, and the independent count is the server's, not the
  // raw citation count: three supports, two origins.
  await expect(inspector.getByTestId("lineage-note")).toBeVisible();
  await expect(inspector.getByTestId("lineage-note"))
    .toContainText(/share one origin/i);
  await expect(inspector.getByTestId("mirror-note").first())
    .toContainText(/Shares an origin/i);
  await expect(inspector.getByTestId("independent-supports"))
    .toContainText(/^\s*2\s*of\s*3/i);

  // Both jurisdictions are on screen, and the claim says it straddles them.
  await expect(inspector.getByTestId("jurisdiction").filter({ hasText: "CA-ON" }).first())
    .toBeVisible();
  await expect(inspector.getByTestId("jurisdiction").filter({ hasText: "EU" }).first())
    .toBeVisible();
  await expect(inspector.getByTestId("scope-note")).toContainText(/more than one jurisdiction/i);

  // Dissent is preserved, not filtered out of the view.
  await expect(inspector.getByTestId("dissent-count")).toContainText(/^\s*1/);
  await expect(inspector.getByText(EU_QUOTE, { exact: false })).toBeVisible();

  // The phone sheet exposes the same inspector; it is a different container, not a
  // different product.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator(".workspace-bar")).toBeVisible({ timeout: 30_000 });
  await page.locator(`[data-node-id="${claimId}"]`).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible({ timeout: 15_000 });
  await sheet.getByRole("tab", { name: "Evidence" }).click();
  await expect(sheet.getByTestId("lineage-note")).toContainText(/share one origin/i);
  await expect(sheet.getByTestId("independent-supports")).toContainText(/2\s*of\s*3/i);
});
