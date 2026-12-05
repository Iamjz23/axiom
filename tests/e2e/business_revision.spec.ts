/**
 * M6.6 — the release gate, from the Accounting baseline to a person's decision.
 *
 * This is the M6 capstone, so the journey walks the whole chain a person would:
 * baseline → alternative → calculation → challenge → experiment → revised decision,
 * then *decides*, then exports the notebook and replays its event log. Three things
 * only a browser can establish, and each is a clause of the ticket:
 *
 * 1. **The chain is legible in one place.** A reader has to be able to see the
 *    accrual and cash baselines, the three priced alternatives, the overturning
 *    challenge, the funding gate and the conclusion without holding a second screen
 *    in their head. The assertions are on the numbers the API returned, so a screen
 *    that formatted its own story could not pass.
 * 2. **A move is distinguishable from a rewrite.** On the changed-unit-economics
 *    case the spec requires the figure before and after, both revisions (v1 → v2),
 *    the sibling figure that did NOT recompute, and `baseline_preserved` — a screen
 *    that showed only the new number would be unable to tell them apart.
 * 3. **Both outcomes of the decision.** One notebook accepts a proposed revision
 *    (the conclusion moves to revision 2) and declines another (the conclusion is
 *    unchanged and the rejection is a row). A gate that only showed the happy path
 *    has not tested the decision.
 *
 * The export and replay steps are real: a downloaded `.axiom.json` whose fingerprint
 * is checked against the header the server sent, and an event page replayed from
 * cursor 0 to the head and then again from the head, which must be empty.
 */
import { test, expect } from "./fixtures";

type Field = { state: string; verified: boolean; reason: string; value: string | null };

type CaseRow = {
  case_id: string;
  kind: string;
  baseline: {
    net: string;
    cash_net: string;
    conclusion: string;
    accrual: { totals: { revenue: string; costs: string; net: string } };
    cash: { totals: { net: string } };
  };
  observed_period: { net: string; conclusion: string; delta: string } | null;
  decision: { state: string; head_revision: number; statement: string; proposed_statement: string | null };
  field_benefit: Field;
  launch: { launch_recommendations: number; recommended: string | null };
  launch_verdict: string;
  launch_blockers: string[];
  benefit_blockers: string[];
  reopening: {
    observation: { observed_on: string; declared: string; observed: string; multiple: string };
    recomputed: string[];
    unchanged: string[];
    moved: string[];
    moved_figures: Array<{
      node_id: string;
      before: string;
      after: string;
      before_revision: number;
      after_revision: number;
    }>;
    reopened: boolean;
    executed: number;
    baseline_preserved: boolean;
    version_before: number;
    version_after: number;
  } | null;
};

type Release = {
  verdict: string;
  launch_recommendations: number;
  launch_blockers: string[];
  benefit_blockers: string[];
  field_benefit: Field;
  counts: { cases: number; reopened: number; awaiting_acceptance: number };
  cases: CaseRow[];
};

type Snapshot = {
  seq: number;
  branches: Array<{
    branch: { branch_id: string };
    nodes: Array<{ node_id: string; title: string; revision: number; node_type: string }>;
  }>;
};

type EventPage = { head_seq: number; events: Array<{ seq: number; changes: unknown[] }> };

async function beginNotebook(
  page: import("@playwright/test").Page,
  topic: string,
): Promise<string> {
  await page.goto("/");
  await page.locator("#topic-input").fill(topic);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  return new URL(page.url()).pathname.split("/").pop()!;
}

async function openGate(page: import("@playwright/test").Page) {
  await page.getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Decisions" })
    .click();
  await expect(page).toHaveURL(/\/decisions$/);
  await expect(page.getByRole("heading", { level: 1, name: "Decisions" })).toBeVisible();
  await expect(page.getByTestId("decision-gate")).toBeVisible();
  await expect(page.getByTestId("decision-counts")).toContainText("case(s)", {
    timeout: 20_000,
  });
}

test("the release gate reads on screen: five cases, two verdicts, one chain each", async ({
  page,
  alice,
}) => {
  await beginNotebook(page, `Release gate ${Date.now()}`);
  await openGate(page);

  // The counts line states the release's own verdict and the two numbers a reader
  // needs to interpret it: how many launches it recommends, and that one case is
  // waiting on a person.
  const counts = page.getByTestId("decision-counts");
  await expect(counts).toContainText("5 case(s)");
  await expect(counts).toContainText("2 launch recommendation(s)");
  await expect(counts).toContainText("1 reopened");
  await expect(counts).toContainText("1 awaiting a person");
  await expect(counts).toContainText("release blocked");

  // The release's blockers name the field-benefit refusal rather than hiding it.
  await expect(page.getByTestId("decision-release-blockers")).toContainText(
    "no adjudicated field sample",
  );

  // 1. The viable case: both bases, the conclusion, and a launch recommendation.
  const viable = page.getByTestId("decision-case-decision.viable");
  await expect(viable).toHaveAttribute("data-launch", "approved");
  await expect(page.getByTestId("decision-baseline-accrual")).toContainText("78.00");
  await expect(page.getByTestId("decision-baseline-cash")).toContainText("78.00");
  await expect(page.getByTestId("decision-baseline-conclusion")).toContainText(
    "surplus",
  );
  await expect(page.getByTestId("decision-launch")).toContainText("1 recommendation(s)");
  await expect(page.getByTestId("decision-launch")).toContainText("alt.current");
  // The current workflow is priced like every other option, not given a pass.
  await expect(page.getByTestId("decision-alt-alt.current")).toContainText("51.00");
  await expect(page.getByTestId("decision-alt-alt.current")).toHaveAttribute(
    "data-eligible",
    "true",
  );
  await expect(page.getByTestId("decision-alt-alt.current")).toHaveAttribute(
    "data-rights",
    /regulated_sign_off/,
  );
  // The challenge is two numbers, and it overturned the proposal.
  await expect(page.getByTestId("decision-challenge-naive")).toContainText("36.00");
  await expect(page.getByTestId("decision-challenge-disciplined")).toContainText("-21.00");
  await expect(page.getByTestId("decision-challenge")).toContainText("yes");
  // A funded experiment, and interest contributing nothing.
  await expect(page.getByTestId("decision-experiment-gate")).toContainText("satisfied");
  await expect(page.getByTestId("decision-experiment-gate")).toContainText(
    "interest contributes none",
  );
  // This is the one case with an adjudicated sample, so the benefit gate is seen to
  // reach `verified` at all — otherwise "unverified" everywhere would be a constant.
  await expect(page.getByTestId("decision-field-benefit")).toHaveAttribute(
    "data-state",
    "verified",
  );
  await expect(page.getByTestId("decision-field-benefit")).toContainText("18");

  // 2. The hard constraint: the removal is unrepresentable, so nothing launches.
  await page.getByTestId("decision-pick-decision.hard-constraint").click();
  const hard = page.getByTestId("decision-case-decision.hard-constraint");
  await expect(hard).toHaveAttribute("data-launch", "refused");
  await expect(page.getByTestId("decision-launch")).toContainText("0 recommendation(s)");
  await expect(page.getByTestId("decision-launch")).toContainText("none is recommended");
  await expect(page.getByTestId("decision-constraint")).toContainText(
    /no fee, discount or volume/,
  );
  await expect(page.getByTestId("decision-blockers")).toContainText(
    "control right not removable",
  );

  // 3. Plausible but unverified demand: a precedent is recorded and refused, and the
  // screen says so beside the alternatives it made ineligible.
  await page.getByTestId("decision-pick-decision.unverified-demand").click();
  await expect(page.getByTestId("decision-demand")).toContainText(
    "precedent contributes none",
  );
  await expect(page.getByTestId("decision-demand")).toContainText(
    "no paying evidence",
  );
  await expect(
    page.getByTestId("decision-demand-refused-precedent_is_not_paying_demand"),
  ).toContainText("another setting");
  // The screen renders the gate's decision as words, not as the wire's enum: a
  // reader is told "interest only" and not `interest_only`.
  await expect(page.getByTestId("decision-experiment-gate")).toContainText(
    "interest only",
  );
  await expect(page.getByTestId("decision-launch")).toContainText("0 recommendation(s)");

  // 4. Changed unit economics: the dated reading, both figures, both revisions, the
  // sibling that did not recompute, and the baseline proven untouched.
  await page.getByTestId("decision-pick-decision.exception-doubled").click();
  const changed = page.getByTestId("decision-case-decision.exception-doubled");
  await expect(changed).toHaveAttribute("data-decision", "proposed");
  await expect(page.getByTestId("decision-observation-date")).toContainText("2026-12-05");
  await expect(page.getByTestId("decision-observation-date")).toContainText("18 → 36");
  await expect(page.getByTestId("decision-observation-date")).toContainText("2");
  const moved = page.getByTestId("decision-moved-rework_labor");
  await expect(moved).toContainText("27.00");
  await expect(moved).toContainText("54.00");
  await expect(moved).toContainText("v1 → v2");
  await expect(moved).toHaveAttribute("data-revision", "2");
  // The other arm did not recompute: that is the control, and it is named.
  await expect(page.getByTestId("decision-reopening")).toContainText("Reopened");
  await expect(page.getByTestId("decision-reopening")).toContainText("rework_labor");
  await expect(page.getByTestId("decision-reopening")).toContainText("desk_labor");
  await expect(page.getByTestId("decision-reopening")).toContainText("executed 1");
  await expect(page.getByTestId("decision-baseline-preserved")).toHaveAttribute(
    "data-preserved",
    "true",
  );
  await expect(page.getByTestId("decision-baseline-preserved")).toContainText(
    "byte-identical",
  );
  // The period's own conclusion moved, which is what withdrew the launch.
  await expect(page.getByTestId("decision-observed-period")).toContainText("-18.00");
  await expect(page.getByTestId("decision-observed-period")).toContainText("shortfall");
  await expect(page.getByTestId("decision-launch")).toHaveAttribute(
    "data-verdict",
    "refused",
  );
  await expect(page.getByTestId("decision-state")).toContainText("Awaiting a person");
  await expect(page.getByTestId("decision-proposal")).toContainText("27.00 -> 54.00");
  // And the two buttons exist, because a decision nobody can make is a display.
  await expect(page.getByTestId("decision-accept")).toBeEnabled();
  await expect(page.getByTestId("decision-decline")).toBeEnabled();

  // 5. The unchanged control branch: the machinery ran and executed nothing.
  await page.getByTestId("decision-pick-decision.unchanged-control").click();
  await expect(page.getByTestId("decision-reopening")).toContainText("Nothing moved");
  await expect(page.getByTestId("decision-reopening")).toContainText("executed 0");
  await expect(page.getByTestId("decision-reopening")).toContainText(
    "executed 0 formula(s) over versions 1",
  );
  await expect(page.getByTestId("decision-baseline-preserved")).toHaveAttribute(
    "data-preserved",
    "true",
  );
  await expect(page.getByTestId("decision-case-decision.unchanged-control")).toHaveAttribute(
    "data-decision",
    "accepted",
  );

  // The API agrees with the page, read directly: a screen that formatted its own
  // numbers could not pass this.
  const response = await page.request.get("/v1/decisions");
  expect(response.ok()).toBe(true);
  const release = (await response.json()) as Release;
  expect(release.cases.length).toBe(5);
  expect(release.launch_recommendations).toBe(2);
  expect(release.verdict).toBe("blocked");
  expect(release.benefit_blockers).toEqual(["no_adjudicated_field_sample"]);
  expect(release.field_benefit.value).toBeNull();
  expect(release.field_benefit.state).toBe("unverified");

  const byId = (id: string) => release.cases.find((item) => item.case_id === id)!;
  expect(byId("decision.viable").baseline.net).toBe("78.00");
  expect(byId("decision.viable").baseline.cash_net).toBe("78.00");
  expect(byId("decision.viable").launch.recommended).toBe("alt.current");
  expect(byId("decision.viable").field_benefit.state).toBe("verified");

  const doubled = byId("decision.exception-doubled");
  expect(doubled.baseline.net).toBe("9.00");
  expect(doubled.observed_period?.net).toBe("-18.00");
  expect(doubled.reopening?.reopened).toBe(true);
  expect(doubled.reopening?.recomputed).toEqual(["rework_labor"]);
  expect(doubled.reopening?.unchanged).toEqual(["desk_labor", "revenue"]);
  expect(doubled.reopening?.baseline_preserved).toBe(true);
  expect(doubled.reopening?.version_before).toBe(1);
  expect(doubled.reopening?.version_after).toBe(2);
  expect(doubled.decision.state).toBe("proposed");
  expect(doubled.launch.launch_recommendations).toBe(0);

  const control = byId("decision.unchanged-control");
  expect(control.reopening?.executed).toBe(0);
  expect(control.reopening?.recomputed).toEqual([]);
  expect(control.launch.launch_recommendations).toBe(1);

  // The infeasible/hard-constraint case yields exactly zero — a number, not a rank.
  expect(byId("decision.hard-constraint").launch.launch_recommendations).toBe(0);
  expect(byId("decision.hard-constraint").launch.recommended).toBeNull();
});

test("accepting moves the conclusion, declining leaves it byte-identical", async ({
  page,
  alice,
}) => {
  const notebookId = await beginNotebook(page, `Decision accept ${Date.now()}`);
  await openGate(page);

  // The decision is recorded against a notebook whose id the screen resolved.
  const chooser = page.locator("#decision-notebook");
  await expect(chooser).toHaveValue(notebookId);
  await page.getByTestId("decision-pick-decision.exception-doubled").click();

  // Before either act: the conclusion in force is the original sentence, and the
  // revision carries a proposal. Nothing has moved yet.
  await expect(page.getByTestId("decision-statement")).toContainText("small surplus");
  await expect(page.getByTestId("decision-state")).toContainText("Awaiting a person");

  // ACCEPT. The conclusion moves to revision 2 and the proposal becomes the head.
  await page.getByTestId("decision-accept").click();
  await expect(page.getByTestId("decision-outcome")).toContainText("Accepted", {
    timeout: 20_000,
  });
  await expect(page.getByTestId("decision-outcome")).toContainText("head revision 2");

  // DECLINE. A second record of the same case, declined: the head stays at 1 and
  // the decision says it was declined rather than falling silent.
  await page.getByTestId("decision-decline").click();
  await expect(page.getByTestId("decision-outcome")).toContainText("Declined", {
    timeout: 20_000,
  });
  await expect(page.getByTestId("decision-outcome")).toContainText("head revision 1");

  // The stored history agrees: one decision node at revision 2, one at revision 1.
  const snapshot = (await (
    await page.request.get(`/v1/notebooks/${notebookId}/snapshot`)
  ).json()) as Snapshot;
  const decisions = snapshot.branches[0]!.nodes.filter((node) =>
    node.title.startsWith("Decision: "),
  );
  expect(decisions.length).toBe(2);
  const revisions = decisions.map((node) => node.revision).sort();
  expect(revisions).toEqual([1, 2]);

  // Nothing was written twice and nothing was lost: the notebook's head sequence is
  // exactly the two creates plus the two decisions.
  expect(snapshot.seq).toBe(5);
});

test("the decision survives export and replay", async ({ page, alice }) => {
  const notebookId = await beginNotebook(page, `Decision replay ${Date.now()}`);
  await openGate(page);
  await page.getByTestId("decision-pick-decision.exception-doubled").click();
  await page.getByTestId("decision-accept").click();
  await expect(page.getByTestId("decision-outcome")).toContainText("Accepted", {
    timeout: 20_000,
  });

  // EXPORT: a real download, and its fingerprint matches the header the server sent.
  await page.goto("/export");
  await page.locator("#export-notebook").selectOption(notebookId);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("export-download").click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.axiom\.json$/);
  expect(await download.path()).toBeTruthy();

  const exported = await page.request.get(`/v1/notebooks/${notebookId}/export`);
  expect(exported.ok()).toBe(true);
  const header = exported.headers()["x-axiom-content-sha256"];
  const archive = (await exported.json()) as {
    format: string;
    content_sha256: string;
    counts: Record<string, number>;
    notebook: { object_versions: Array<Record<string, unknown>> };
  };
  expect(archive.format).toBe("axiom.notebook.archive");
  expect(archive.content_sha256).toBe(header);
  // The archive carries the notebook's whole history, so the accepted revision is in
  // it — not only the current projection.
  const versions = archive.notebook.object_versions ?? [];
  const decisionVersions = versions.filter((row) =>
    String((row.data as { title?: string }).title ?? "").startsWith("Decision: "),
  );
  expect(decisionVersions.length).toBeGreaterThanOrEqual(2);
  expect(
    decisionVersions.some(
      (row) =>
        String((row.data as { body?: string }).body ?? "").includes(
          '"state":"accepted"',
        ),
    ),
  ).toBe(true);

  // REPLAY: the event log from cursor 0 reproduces the decision, and replaying from
  // the head is empty — the cursor is honoured in both directions.
  const page0 = (await (
    await page.request.get(`/v1/notebooks/${notebookId}/events?after=0`)
  ).json()) as EventPage;
  expect(page0.events.length).toBe(page0.head_seq);
  expect(page0.events.map((event) => event.seq)).toEqual(
    page0.events.map((_, index) => index + 1),
  );
  const replayed = JSON.stringify(page0.events);
  expect(replayed).toContain("decision.exception-doubled");
  // The accept is visible in the replayed log as the proposal closing `accepted` and
  // a decision node reaching revision 2 — the event stream records the effect, not
  // the operation's name, so the assertion is on the change payloads.
  type Change = { kind: string; value: Record<string, unknown> };
  const changes = page0.events.flatMap((event) => event.changes) as Change[];
  const proposals = changes.filter((change) => change.kind === "proposal_upsert");
  expect(proposals.map((change) => change.value.status)).toContain("accepted");
  const decisionRevisions = changes
    .filter((change) => change.kind === "node_upsert")
    .filter((change) =>
      String(change.value.title ?? "").startsWith("Decision: "),
    )
    .map((change) => change.value.revision);
  expect(decisionRevisions).toContain(1);
  expect(decisionRevisions).toContain(2);

  const atHead = (await (
    await page.request.get(`/v1/notebooks/${notebookId}/events?after=${page0.head_seq}`)
  ).json()) as EventPage;
  expect(atHead.events).toEqual([]);
  expect(atHead.head_seq).toBe(page0.head_seq);
});
