import { visitProof } from "./proof";
import { expect, test, type Page } from "@playwright/test";

/**
 * W4b / UX-01: launch, intent and return.
 *
 * A board is started for a decision, not for a catalog entry: the three paths
 * ask the same four questions, a complete form travels with the creation call,
 * a legacy board is never given an invented intent, and the next visit is told
 * what changed since the last one was marked seen.
 */

const DECISION = "Release or hold an invoice exception?";
const EVIDENCE = "Three exception logs\nOne operator interview";

async function clearNotebook(page: Page): Promise<void> {
  const response = await page.request.get("/api/blueprints");
  const body = (await response.json()) as { items: Array<{ id: string }> };
  for (const item of body.items) {
    await page.request.delete(`/api/blueprints/${item.id}`);
  }
}

async function readState(page: Page): Promise<{
  blueprint: { id: string; title: string } | null;
  branch: { id: string; rev: number } | null;
}> {
  const response = await page.request.get("/api/state");
  return (await response.json()) as {
    blueprint: { id: string; title: string } | null;
    branch: { id: string; rev: number } | null;
  };
}

async function readIntent(
  page: Page,
  blueprintId: string,
): Promise<{ intent: Record<string, unknown> | null; rev: number | null }> {
  const response = await page.request.get(`/api/blueprints/${blueprintId}/intent`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as {
    intent: Record<string, unknown> | null;
    rev: number | null;
  };
}

async function fillIntent(
  page: Page,
  input: {
    decision?: string;
    owner?: string;
    evidence?: string;
    artifact?: string;
  } = {},
): Promise<void> {
  await page.locator("#intent-decision").fill(input.decision ?? DECISION);
  await page.locator("#intent-owner").fill(input.owner ?? "AP desk lead");
  await page.locator("#intent-evidence").fill(input.evidence ?? EVIDENCE);
  await page.locator("#intent-artifact").fill(input.artifact ?? "A one-page release rule");
}

test("a blank notebook asks each path for a decision and stores the intent with the start", async ({
  page,
}) => {
  await clearNotebook(page);
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#start-gate")).toBeVisible();

  // One wording across the three paths, and one form under each.
  const routes = [
    { button: "#route-role", label: "Understand a role" },
    { button: "#route-operation", label: "Fix a workflow" },
    { button: "#route-business", label: "Test an offer" },
  ] as const;
  for (const route of routes) {
    await page.locator(route.button).click();
    await expect(page.locator(route.button)).toHaveText(route.label);
    await expect(page.locator("#route-promise")).toBeVisible();
    await expect(page.locator("#intent-form")).toBeVisible();
    await expect(page.locator("#intent-decision")).toBeVisible();
    await expect(page.locator("#intent-owner")).toBeVisible();
    await expect(page.locator("#intent-evidence")).toBeVisible();
    await expect(page.locator("#intent-artifact")).toBeVisible();
    // The start mode is derived from the button pressed, not a radio.
    await expect(page.locator("#intent-start-mode")).toContainText("set by the button you press");
    await expect(page.locator('input[name="intent-mode"]')).toHaveCount(0);
  }

  // A complete form is attached to the creation of a sample case.
  await page.locator("#route-operation").click();
  await fillIntent(page);
  await page.locator("#intent-save").click();
  await expect(page.locator("#intent-saved")).toContainText("Intent ready");
  await page.locator("#pack-ap-exception").click();
  await expect(page.locator("#feasible-units")).toHaveText("15 served");

  const state = await readState(page);
  expect(state.blueprint).not.toBeNull();
  const stored = await readIntent(page, state.blueprint!.id);
  expect(stored.rev).toBe(0);
  expect(stored.intent).toMatchObject({
    path: "workflow",
    decision: DECISION,
    decision_owner: "AP desk lead",
    day_end_artifact: "A one-page release rule",
    evidence: ["Three exception logs", "One operator interview"],
    start_mode: "sample",
    pack_id: "ap-exception",
  });

  await expect(page.locator("#intent-summary")).toContainText(DECISION);
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  // A cold reload restores the declaration and the case brief reads it.
  await expect(page.locator("#intent-summary")).toContainText(DECISION);
  await expect(page.locator("#intent-summary")).toContainText("Fix a workflow");
  await expect(page.locator("#intent-summary")).toContainText("Owner: AP desk lead");
  await expect(page.locator("#intent-summary")).toContainText("Evidence: 2 items");

  // First visit: the only in-app way to start the return history is the panel
  // the banner opens. Marking it seen clears the banner for the next load.
  await expect(page.locator("#return-banner")).toContainText("no return marker yet");
  await page.locator("#open-return-screen").click();
  await expect(page.locator("#return-screen")).toBeVisible();
  await expect(page.locator("#return-changed")).toContainText("Nothing has changed");
  await page.locator("#return-mark-seen").click();
  await expect(page.locator("#return-seen")).toContainText("Marked as seen");
  await page.keyboard.press("Escape");
  await expect(page.locator("#return-banner")).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#return-banner")).toHaveCount(0);
});

test("a legacy board invents no intent, and the panel creates one", async ({ page }) => {
  await clearNotebook(page);
  const created = await page.request.post("/api/blueprints", {
    data: { title: "Legacy board" },
  });
  expect(created.status()).toBe(201);
  const blueprintId = ((await created.json()) as { blueprint: { id: string } }).blueprint.id;

  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#intent-summary")).toHaveText(
    "No intent yet — state the decision",
  );
  expect(await readIntent(page, blueprintId)).toEqual({ intent: null, rev: null });
  await expect(page.locator("#open-intent")).toBeVisible();

  await page.locator("#open-intent").click();
  await expect(page.locator("#intent-panel")).toBeVisible();
  await expect(page.locator("#intent-rev")).toContainText("No saved intent yet");
  await expect(page.locator("#intent-path")).toHaveValue("workflow");
  // A legacy board reads how it began from what it holds: no pack, no source.
  await expect(page.locator("#intent-start-mode")).toContainText("A blank board");
  await expect(page.locator('input[name="intent-mode"]')).toHaveCount(0);
  await page.locator("#intent-path").selectOption("offer");
  await fillIntent(page);
  await page.locator("#intent-save").click();
  await expect(page.locator("#intent-saved")).toContainText("Saved at revision 0");
  await expect(page.locator("#intent-rev")).toContainText("Revision 0");

  await page.keyboard.press("Escape");
  await expect(page.locator("#intent-panel")).toHaveCount(0);
  await expect(page.locator("#intent-summary")).toContainText("Test an offer");
  await expect(page.locator("#intent-summary")).toContainText(DECISION);
  const stored = await readIntent(page, blueprintId);
  expect(stored.intent).toMatchObject({ path: "offer", start_mode: "blank", decision: DECISION });

  // A second writer moves the intent; this panel's stale base_rev is refused,
  // shown with the server's revision, and never overwrites the newer row.
  const external = await page.request.put(`/api/blueprints/${blueprintId}/intent`, {
    data: {
      path: "offer",
      decision: "Ask the buyer before releasing.",
      decision_owner: "Desk lead",
      evidence: [],
      day_end_artifact: "A release rule",
      start_mode: "blank",
      base_rev: 0,
    },
  });
  expect(external.ok()).toBeTruthy();
  await page.locator("#open-intent").click();
  await expect(page.locator("#intent-panel")).toBeVisible();
  await expect(page.locator("#intent-rev")).toContainText("Revision 0");
  await page.locator("#intent-decision").fill("A stale tab overwrote the intent.");
  await page.locator("#intent-save").click();
  await expect(page.locator("#intent-error")).toContainText("revision 1");
  await expect(page.locator("#intent-reload")).toBeVisible();
  await page.locator("#intent-reload").click();
  await expect(page.locator("#intent-rev")).toContainText("Revision 1");
  await expect(page.locator("#intent-decision")).toHaveValue("Ask the buyer before releasing.");
  const kept = await readIntent(page, blueprintId);
  expect(kept.rev).toBe(1);
  expect(kept.intent).toMatchObject({ decision: "Ask the buyer before releasing." });
});

test("a fork keeps the intent, and the return banner clears when the visit is seen", async ({
  page,
}) => {
  await clearNotebook(page);
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#start-gate")).toBeVisible();

  await fillIntent(page);
  await page.locator("#pack-ap-exception").click();
  await expect(page.locator("#feasible-units")).toHaveText("15 served");
  const started = await readState(page);
  const blueprintId = started.blueprint!.id;
  const baselineId = started.branch!.id;

  // A fork is a branch inside the same blueprint, so the intent row is shared.
  await page.locator("#fork-name").fill("Stress test");
  await page.locator("#fork-button").click();
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  await expect(page.locator("#intent-summary")).toContainText(DECISION);
  expect((await readIntent(page, blueprintId)).intent).toMatchObject({ decision: DECISION });

  // Back on the baseline, record that this visit was seen.
  await page.locator("#branch-select").selectOption(baselineId);
  const baseline = (await (
    await page.request.get(`/api/branches/${baselineId}`)
  ).json()) as { rev: number };
  const marked = await page.request.put(`/api/blueprints/${blueprintId}/intent/seen`, {
    data: { branch_id: baselineId, rev: baseline.rev, run_id: null },
  });
  expect(marked.ok()).toBeTruthy();
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#return-banner")).toHaveCount(0);

  // One edit moves the revision; the next visit is told what changed.
  await page.locator("#add-process").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#return-banner")).toBeVisible();
  await expect(page.locator("#return-banner")).toContainText("Revision moved");
  await page.locator("#open-return-screen").click();
  await expect(page.locator("#return-screen")).toBeVisible();
  await expect(page.locator("#return-case")).toContainText(DECISION);
  await expect(page.locator("#return-last-freeze")).toHaveText("No frozen run yet");
  await expect(page.locator("#return-changed")).toContainText("Revision moved");
  await expect(page.locator("#return-next")).not.toBeEmpty();

  // Marking the visit seen is explicit and clears the banner for good.
  await page.locator("#return-mark-seen").click();
  await expect(page.locator("#return-seen")).toContainText("Marked as seen");
  await expect(page.locator("#return-banner")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#return-banner")).toHaveCount(0);
  await expect(page.locator("#intent-summary")).toContainText(DECISION);
});

test("an incomplete form never blocks a start and never invents a summary", async ({ page }) => {
  await clearNotebook(page);
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#start-gate")).toBeVisible();

  await page.locator("#intent-decision").fill(DECISION);
  await page.locator("#intent-save").click();
  await expect(page.locator("#intent-error")).toContainText("decision owner");

  // The form is incomplete; the learner can still explore the sample.
  await page.locator("#start-seed").click();
  await expect(page.locator("#feasible-units")).toHaveText("6 served");
  await expect(page.locator("#intent-summary")).toHaveText(
    "No intent yet — state the decision",
  );
  const state = await readState(page);
  expect(state.blueprint).not.toBeNull();
  expect(await readIntent(page, state.blueprint!.id)).toEqual({ intent: null, rev: null });
});

test("a custom-source start from a blank database stores a private start and links the source", async ({
  page,
}) => {
  await clearNotebook(page);
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#route-role").click();
  await fillIntent(page);
  await page.locator("#custom-word").fill("approvals");
  await page.locator("#custom-source-title").fill("Synthetic customer note");
  // Shareable scope must not turn the start into a sample.
  await page.locator("#custom-source-scope").selectOption("shareable");
  await page.locator("#custom-source-text").fill("Synthetic note: approvals wait two days.");
  await page.locator("#start-custom").click();
  await expect(page.locator("#intent-summary")).toContainText("Start: My private source");

  const state = await readState(page);
  const blueprintId = state.blueprint!.id;
  await expect
    .poll(async () => (await readIntent(page, blueprintId)).intent?.source_id ?? null)
    .not.toBeNull();
  const sources = (await (await page.request.get(`/api/blueprints/${blueprintId}/sources`)).json()) as {
    items: Array<{ id: string; source_type: string }>;
  };
  expect(sources.items).toHaveLength(1);
  const stored = await readIntent(page, blueprintId);
  expect(stored.intent).toMatchObject({
    start_mode: "private",
    source_id: sources.items[0].id,
    path: "role",
  });
  await page.reload();
  await expect(page.locator("#intent-summary")).toContainText("Start: My private source");
});
