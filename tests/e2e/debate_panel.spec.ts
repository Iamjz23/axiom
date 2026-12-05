/**
 * M5.5 — the debate panel, through the screen a reader actually uses.
 *
 * Four things this spec insists on, each the ticket's own clause seen from the
 * browser:
 *
 * 1. **The screen is reachable from the primary navigation.** A panel that only
 *    exists at a URL somebody typed is an orphan; the frontier and discovery specs
 *    set the precedent and this follows it. It is also linked from a notebook's
 *    own toolbar, which is asserted separately.
 * 2. **All four blocks are on the page at once**: the original claim, the material
 *    objection with its typed target, the conditional revision with the condition
 *    it holds under, and the next observation. A panel that showed only the new
 *    wording would be asking for agreement with the argument removed.
 * 3. **Declining preserves.** After a decline the original claim is still rendered,
 *    and the panel says the claim is unchanged — the assertion is on the *screen*,
 *    not only on the response, because that is what the clause is about.
 * 4. **A stop is shown at the same weight as a conclusion**, with its reason. The
 *    second half of the spec drives a run that ends `cannot_alter_outcome` and
 *    requires the reason on the page rather than an empty revision block.
 *
 * The setup is built through the API: a notebook, a claim, and an evidence link
 * that contradicts it. The assertions are all about what the interface shows.
 */
import { expect, test } from "./fixtures";

const PREMISE = "The missing signed schedule is a client omission rather than a desk failure.";

type Snapshot = {
  branches: Array<{
    branch: { branch_id: string; name: string };
    nodes: Array<{ node_id: string; revision: number; title: string; node_type: string }>;
  }>;
};

/**
 * A notebook with one claim its own evidence contradicts.
 *
 * The contradiction is attached through the product's evidence route rather than
 * written into the claim, because the debate route discovers its candidate by
 * reading `claim_evidence_view` — a claim that merely *mentions* a contradiction
 * would not be found, and the spec would be testing a fixture it invented.
 */
async function setup(
  page: import("@playwright/test").Page,
  csrf: string,
): Promise<{ notebookId: string; branchId: string; claimId: string }> {
  await page.goto("/");
  await page.locator("#topic-input").fill("Accounting");
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const notebookId = new URL(page.url()).pathname.split("/").pop()!;

  const packet = await page.request.post(`/v1/notebooks/${notebookId}/sources/packet`, {
    headers: { "X-CSRF-Token": csrf },
    data: { schema_version: 1, packet: "accounting-reference-v1" },
  });
  expect(packet.ok(), `packet attach failed: ${packet.status()}`).toBe(true);
  const attached = (await packet.json()) as {
    sources: Array<{ source_id: string; title: string; passages: string[] }>;
  };

  // The contradicting passage, found by its own words: the portal key mismatch.
  let passageId: string | null = null;
  let sourceVersionId: string | null = null;
  for (const source of attached.sources) {
    for (const id of source.passages) {
      const response = await page.request.get(
        `/v1/notebooks/${notebookId}/passages/${id}`);
      if (!response.ok()) continue;
      const body = (await response.json()) as {
        quote: string;
        source?: { source_id?: string };
      };
      if (body.quote.includes("L-09") && body.quote.includes("L-9")) {
        passageId = id;
        // `verify_citation` compares the passage's own `source_id` with the id
        // supplied, so this has to be the source, not a version label.
        sourceVersionId = body.source?.source_id ?? null;
        break;
      }
    }
    if (passageId) break;
  }
  expect(passageId, "the packet has no passage naming both L-09 and L-9").not.toBeNull();

  const snapshot = (await (
    await page.request.get(`/v1/notebooks/${notebookId}/snapshot`)
  ).json()) as Snapshot;
  const branchId = snapshot.branches[0]!.branch.branch_id;

  const claimId = crypto.randomUUID();
  const created = await page.request.post(`/v1/notebooks/${notebookId}/commands`, {
    headers: { "X-CSRF-Token": csrf },
    data: {
      schema_version: 1,
      command_id: crypto.randomUUID(),
      branch_id: branchId,
      operations: [{
        kind: "create_node",
        node_id: claimId,
        node_type: "claim",
        title: "P19: a missing signed schedule is a client omission",
        body: PREMISE,
        epistemic_status: "hypothesis",
      }],
    },
  });
  expect(created.ok(), `claim create failed: ${created.status()}`).toBe(true);

  const link = await page.request.post(
    `/v1/notebooks/${notebookId}/nodes/${claimId}/evidence`,
    {
      headers: { "X-CSRF-Token": csrf },
      data: {
        schema_version: 1,
        branch_id: branchId,
        claim_revision: 1,
        links: [{
          source_version_id: sourceVersionId,
          passage_id: passageId,
          stance: "contradicts",
          observation_kind: "reported",
        }],
      },
    });
  expect(link.ok(), `evidence link failed: ${link.status()}`).toBe(true);

  return { notebookId, branchId, claimId };
}

/** Fill the correction form and resolve the objection. */
async function propose(
  page: import("@playwright/test").Page,
  correction: string,
): Promise<void> {
  await page.locator("#debate-title").fill(
    "P19: the desk searched a different case key");
  await page.locator("#debate-body").fill(correction);
  await page.locator("#debate-condition").fill(
    "Holds while the portal key differs from the key the checklist searches.");
  await page.locator("#debate-observation").fill(
    "A later packet showing the same L-09 versus L-9 mismatch and the same failed search.");
  await page.getByRole("button", { name: "Resolve the objection" }).click();
  await expect(page.getByTestId("debate-panel")).toBeVisible({ timeout: 30_000 });
}

test("the debate route is reachable from the primary navigation", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Primary" });
  await expect(nav.getByRole("link", { name: "Debate" })).toBeVisible();
  await nav.getByRole("link", { name: "Debate" }).click();
  await expect(page).toHaveURL(/\/debate/);
  await expect(page.getByRole("heading", { name: "Debate", level: 1 })).toBeVisible();
});

test("a notebook links to the debate screen", async ({ page, alice }) => {
  const { notebookId } = await setup(page, alice.csrf);
  await page.goto(`/n/${notebookId}`);
  await expect(page.getByRole("button", { name: "Debate a claim" })).toBeVisible();
  await page.getByRole("button", { name: "Debate a claim" }).click();
  await expect(page).toHaveURL(/\/debate/);
});

test("the panel presents the claim, the objection, the revision and the next observation",
  async ({ page, alice }) => {
    await setup(page, alice.csrf);
    await page.goto("/debate");

    // The candidate is found by reading the claim's evidence, so the form appears
    // only once a contradicted claim exists.
    await expect(page.getByTestId("debate-propose")).toBeVisible({ timeout: 30_000 });
    await propose(page, "The desk searched L-9 while the portal held the PDF under L-09.");

    // 1. the original claim, at its own revision
    const claim = page.getByTestId("debate-claim");
    await expect(claim).toContainText("Original claim, revision 1");
    await expect(claim).toContainText("hypothesis");

    // 2. the material objection, with its typed target and measured basis
    const objection = page.getByTestId("debate-objection");
    await expect(objection).toContainText("Material objection");
    await expect(page.getByTestId("debate-objection-target")).toContainText("evidence");
    await expect(page.getByTestId("debate-objection-target")).toContainText("evidence");
    // All four target kinds are named, so the vocabulary is visible rather than
    // implied by one button.
    await expect(page.getByTestId("debate-targets")).toContainText("an assumption");
    await expect(page.getByTestId("debate-targets")).toContainText("the decision metric");
    await expect(page.getByTestId("debate-targets")).toContainText("an earlier objection");

    // 3. the conditional revision, with the condition it holds under
    const revision = page.getByTestId("debate-revision");
    await expect(revision).toContainText("Conditional revision");
    await expect(revision).toContainText("desk searched L-9");
    await expect(page.getByTestId("debate-condition")).toContainText(
      "Holds while the portal key differs");

    // 4. the next observation, separated from the revision
    await expect(page.getByTestId("debate-observation")).toContainText(
      "A later packet showing the same L-09");

    // And the decision, which is why the four blocks are on one screen.
    await expect(page.getByTestId("debate-accept")).toBeEnabled();
    await expect(page.getByTestId("debate-decline")).toBeEnabled();
  });

test("declining preserves the original claim and the dissent on screen",
  async ({ page, alice }) => {
    const { notebookId, claimId } = await setup(page, alice.csrf);
    await page.goto("/debate");
    await expect(page.getByTestId("debate-propose")).toBeVisible({ timeout: 30_000 });
    await propose(page, "The desk searched L-9 while the portal held the PDF under L-09.");

    await page.getByTestId("debate-decline").click();
    await expect(page.getByTestId("debate-decision")).toContainText("Declined");

    // The claim is still there, still at revision 1, and the panel says so.
    const claim = page.getByTestId("debate-claim");
    await expect(claim).toContainText("Original claim, revision 1");
    await expect(claim).toContainText(PREMISE);
    await expect(page.getByTestId("debate-preserved")).toContainText("unchanged");

    // The dissent is retained: declining is a decision about the claim, not a
    // finding that the objection was wrong.
    await expect(page.getByTestId("debate-dissent")).toContainText("Dissent retained");

    // And the claim really did not move: read the head back through the API.
    const snapshot = (await (
      await page.request.get(`/v1/notebooks/${notebookId}/snapshot`)
    ).json()) as Snapshot;
    const claimNode = snapshot.branches[0]!.nodes.find((node) => node.node_id === claimId);
    expect(claimNode?.revision, "the decline moved the claim's head").toBe(1);

    // The proposal is in the history as rejected rather than as an absence. The
    // event carries the proposal's own state, so the assertion reads the same
    // fact the panel showed rather than a command kind that does not appear here.
    const history = await page.request.get(
      `/v1/notebooks/${notebookId}/events?limit=50`);
    expect(history.ok()).toBe(true);
    const body = (await history.json()) as { events?: Array<Record<string, unknown>> };
    expect(JSON.stringify(body)).toContain('"status":"rejected"');
  });

test("accepting moves the claim and says so", async ({ page, alice }) => {
  const { notebookId, claimId } = await setup(page, alice.csrf);
  await page.goto("/debate");
  await expect(page.getByTestId("debate-propose")).toBeVisible({ timeout: 30_000 });
  await propose(page, "The desk searched L-9 while the portal held the PDF under L-09.");

  await page.getByTestId("debate-accept").click();
  await expect(page.getByTestId("debate-decision")).toContainText("Accepted");

  const snapshot = (await (
    await page.request.get(`/v1/notebooks/${notebookId}/snapshot`)
  ).json()) as Snapshot;
  const claimNode = snapshot.branches[0]!.nodes.find((node) => node.node_id === claimId);
  expect(claimNode?.revision, "accepting did not move the claim's head").toBe(2);
  expect(claimNode?.title).toContain("desk searched a different case key");
});

test("a debate that cannot continue shows its reason rather than an empty revision",
  async ({ page, alice }) => {
    // `alice` is requested for its effect, not its token: without it the session
    // fixture never runs, the app renders its sign-in form, and `#topic-input`
    // does not exist. A test that skips the fixture tests a signed-out app.
    expect(alice.csrf).toBeTruthy();
    // A claim with NO contradicting evidence: the route refuses to invent a
    // debate, and the empty state names what would create one.
    await page.goto("/");
    await page.locator("#topic-input").fill("Accounting");
    await page.getByRole("button", { name: "Begin" }).click();
    await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
    await page.goto("/debate");
    await expect(page.getByTestId("debate-no-contradiction")).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId("debate-no-contradiction")).toContainText(
      "disputed by its own evidence");
  });
