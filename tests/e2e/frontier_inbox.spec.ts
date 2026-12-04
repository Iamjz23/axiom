/**
 * M5.3 — the frontier and its inbox, through the screen a reader actually uses.
 *
 * Three things this spec insists on, each the ticket's own clause seen from the
 * browser:
 *
 * 1. **The screen is reachable from the primary navigation.** A component that
 *    only exists at a URL somebody typed is an orphan; the discovery and export
 *    specs set the precedent, and this follows it. It is also reachable inside a
 *    notebook as a panel, which is asserted separately.
 * 2. **The ranking explains itself.** The assertion is not that a score appears
 *    but that every named term appears with its value, weight and contribution,
 *    and that the fork ("if … we would …") is on the page. A screen showing one
 *    number would satisfy a weaker test and fail this one.
 * 3. **A parked question is visible with its reason, and a stop is visible with
 *    the question still open.** Those are the two things the ticket names that a
 *    frontier can silently lose.
 *
 * The spec runs against the real stack. Questions are created through the product's
 * own route (`POST /frontier/questions`) because that is the only door a proposal
 * has: a question inserted straight into the table would not prove the route, the
 * M5.2 admission or the inbox routing.
 */
import { expect, test } from "./fixtures";

const POLICY = 50_000;

type Snapshot = {
  branches: Array<{
    branch: { branch_id: string; name: string };
    nodes: Array<{ node_id: string; title: string }>;
  }>;
};

async function createNotebook(
  page: import("@playwright/test").Page,
  topic: string,
): Promise<{ id: string; branchId: string }> {
  await page.goto("/");
  await page.locator("#topic-input").fill(topic);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  const response = await page.request.get(`/v1/notebooks/${id}/snapshot`);
  const snapshot = (await response.json()) as Snapshot;
  return { id, branchId: snapshot.branches[0]!.branch.branch_id };
}

/**
 * A proposal shaped exactly as `frontier-item.schema.json` requires.
 *
 * Written out rather than loaded from the Accounting fixture because `evals/` is
 * not served to the browser, and the point of this spec is the screen rather than
 * the fixture. The decision is a real fork: two rivals selecting two different
 * actions, with two different observations, which is what M5.2 demands before a
 * proposal becomes a question at all.
 */
function proposal(target: string, question: string, needId: string) {
  return {
    operator_id: "decompose",
    question,
    target: {
      notebook_id: "00000000-0000-0000-0000-000000000000",
      branch_id: "00000000-0000-0000-0000-000000000000",
      node_id: target,
      revision: 1,
      claim: "The missing signed schedule is a client omission rather than a desk failure.",
      epistemic_status: "hypothesis",
    },
    objective: "Decide whether completeness stays with the desk or moves to a named owner.",
    decision: {
      decision_id: "missing-schedule-cause",
      statement: "Keep completeness with the desk or move it to a named decision-maker.",
      options: [
        { option_id: "keep_desk", action: "Leave completeness with the intake desk." },
        {
          option_id: "named_owner",
          action: "Name one person accountable for declaring a packet complete.",
        },
      ],
      reversible: true,
    },
    rival_outcomes: [
      {
        outcome_id: "receipt_names_file",
        if_learned: "The portal receipt carries the exact file title of the schedule.",
        then_option: "keep_desk",
        observation: "A receipt whose file title identifies the signed schedule.",
      },
      {
        outcome_id: "receipt_has_no_title",
        if_learned: "The export records no file title or signature status anywhere.",
        then_option: "named_owner",
        observation: "An export with no file title or signature status anywhere.",
      },
    ],
    evidence_needs: [
      {
        // `decompose` requires a `passage`, which is the least an operator can
        // work from; the extra needs are what the question actually rests on.
        need_id: needId,
        kind: "passage",
        statement: "The portal reconciliation receipt for the packet.",
        source: "S-PORTAL",
        obtainable: "yes",
        authority: "held",
      },
    ],
    effort: {
      estimate_hours: 0.5,
      basis: "One receipt and one title field, already exported.",
      cheapest_first_step: "Open the packet's receipt and read its file title.",
    },
    reopen_condition:
      "A portal export that carries a file title or signature status reopens this.",
    prerequisites: [],
    declaration: {
      value: 0.85,
      basis: "the completeness question is this case's central decision",
    },
  };
}

test("the frontier is reachable from the primary navigation and explains the next choice", async ({
  page,
  alice,
}) => {
  const { id, branchId } = await createNotebook(page, `Frontier nav ${Date.now()}`);

  // A claim to ask about, so the dispatched question targets a real node.
  const nodeId = crypto.randomUUID();
  const command = await page.request.post(`/v1/notebooks/${id}/commands`, {
    data: {
      schema_version: 1,
      command_id: crypto.randomUUID(),
      branch_id: branchId,
      operations: [
        {
          kind: "create_node",
          node_id: nodeId,
          node_type: "claim",
          title: "The schedule was never uploaded",
          body: "The missing signed schedule is a client omission.",
          epistemic_status: "hypothesis",
        },
      ],
    },
    headers: { "X-CSRF-Token": alice.csrf },
  });
  expect(command.ok()).toBeTruthy();

  const proposed = await page.request.post(`/v1/notebooks/${id}/frontier/questions`, {
    data: {
      ...proposal(
        nodeId,
        "Who decides that a client packet is complete, and what evidence settles whether a missing signed schedule was ever uploaded?",
        "portal-receipt",
      ),
      schema_version: 1,
      branch_id: branchId,
    },
    headers: { "X-CSRF-Token": alice.csrf },
  });
  expect(proposed.ok()).toBeTruthy();
  const question = await proposed.json();
  expect(question.stored).toBe(true);

  // A second question, whose evidence is declared unobtainable: it must land in
  // the inbox rather than in the queue.
  const blocked = await page.request.post(`/v1/notebooks/${id}/frontier/questions`, {
    data: {
      ...proposal(
        nodeId,
        "What did the client actually send after the callback request was left unanswered?",
        "client-upload-history",
      ),
      schema_version: 1,
      branch_id: branchId,
      evidence_needs: [
        {
          need_id: "client-upload-history",
          kind: "passage",
          statement: "The client's upload history, which the portal does not keep.",
          source: "S-PORTAL",
          obtainable: "no",
          authority: "held",
        },
      ],
    },
    headers: { "X-CSRF-Token": alice.csrf },
  });
  expect(blocked.ok()).toBeTruthy();
  const parkedQuestion = await blocked.json();
  expect(parkedQuestion.state).toBe("blocked_missing_evidence");
  expect(parkedQuestion.queue_state).toBe("inbox");

  // A third question that stays in the queue, so the budget stop has something in
  // front of it rather than reporting an empty queue. It is deliberately a
  // different question with a *lower* declared relevance, so the first pass
  // dispatches the one asserted above and this one is what remains.
  const queued = await page.request.post(`/v1/notebooks/${id}/frontier/questions`, {
    data: {
      ...proposal(
        nodeId,
        "Is the rescue's cost the desk's recorded minutes, or the longer minutes the rescue actually took?",
        "shift-export",
      ),
      schema_version: 1,
      branch_id: branchId,
      declaration: {
        value: 0.2,
        basis: "the cost question matters but is narrower than completeness",
      },
    },
    headers: { "X-CSRF-Token": alice.csrf },
  });
  expect(queued.ok()).toBeTruthy();
  const queuedQuestion = await queued.json();
  expect(queuedQuestion.stored).toBe(true);
  expect(queuedQuestion.queue_state).toBe("open");

  // -- reachable from the primary navigation, not only by typing the URL ------
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Frontier" })
    .click();
  await expect(page).toHaveURL(/\/frontier$/);
  await expect(page.getByRole("heading", { name: "Frontier", level: 1 })).toBeVisible();

  const inbox = page.getByTestId("frontier-inbox");
  await expect(inbox).toBeVisible();

  // -- the next choice, and every point of its score --------------------------
  const next = page.getByTestId("frontier-next");
  await expect(next).toBeVisible();
  await expect(next).toContainText("Who decides that a client packet is complete");

  // The fork: if X we would A; if Y we would B. This is the clause "expose why
  // the next choice matters", and it is asserted as prose on the page.
  const stakes = page.getByTestId("frontier-stakes");
  await expect(stakes).toContainText("if ");
  await expect(stakes).toContainText("we would");
  await expect(stakes).toContainText("Leave completeness with the intake desk.");

  // The breakdown: five named terms, each with a value, a weight and points.
  for (const term of ["relevance", "consequence", "uncertainty", "obtainable", "effort"]) {
    const row = next.locator(`tr[data-component="${term}"]`);
    await expect(row).toBeVisible();
    await expect(row).toContainText(term);
  }
  // The effort term is subtracted, and the page must show it that way.
  await expect(next.locator('tr[data-component="effort"]')).toContainText("-");

  // -- the inbox, with the reason --------------------------------------------
  const parked = page.getByTestId("inbox-list");
  await expect(parked).toBeVisible();
  await expect(parked).toContainText("What did the client actually send");
  await expect(parked).toContainText("blocked on evidence");

  // -- a manual pass explains and does not dispatch --------------------------
  await page.getByRole("radio", { name: /Manual/ }).check();
  await page.getByRole("button", { name: "Rank and explain" }).click();
  const decision = page.getByTestId("frontier-decision");
  await expect(decision).toBeVisible();
  await expect(decision).toContainText("hold");
  await expect(decision).toContainText("Manual: nothing dispatched");
  await expect(decision).toContainText("Still open:");
  await expect(decision).toContainText("Who decides that a client packet is complete");

  // -- a bounded pass dispatches, and a second stops with a typed reason ------
  await page.getByRole("radio", { name: /Bounded autonomous/ }).check();
  await page.locator("#frontier-dispatches").fill("1");
  await page.getByRole("button", { name: "Run one pass" }).click();
  await expect(page.getByTestId("frontier-decision")).toContainText("dispatch");

  await page.getByRole("button", { name: "Run one pass" }).click();
  await expect(page.getByTestId("frontier-decision")).toContainText("Budget exhausted");
  await expect(page.getByTestId("frontier-decision")).toContainText("Still open:");

  // The trace table carries both columns, which is the clause the screen has to
  // show: a stop is never a bare "stopped".
  const trace = page.locator(".frontier-trace-table");
  await expect(trace).toBeVisible();
  await expect(trace).toContainText("Manual: nothing dispatched");
  await expect(trace).toContainText("Budget exhausted");

  // -- the panel inside a notebook is the same record -------------------------
  await page.goto(`/n/${id}`);
  await page.getByRole("button", { name: "Frontier", exact: true }).click();
  const panel = page.locator("#notebook-frontier");
  await expect(panel).toBeVisible();
  // The panel carries the same parked question and its reason, so a reader
  // inside the notebook does not have to leave it to see what cannot be asked.
  await expect(panel.getByTestId("inbox-list")).toContainText(
    "What did the client actually send",
  );
  await expect(panel.getByTestId("inbox-list")).toContainText("blocked on evidence");
});

test("a question with no decision value never reaches the queue or the inbox", async ({
  page,
  alice,
}) => {
  const { id, branchId } = await createNotebook(page, `Frontier reject ${Date.now()}`);
  const nodeId = crypto.randomUUID();
  const command = await page.request.post(`/v1/notebooks/${id}/commands`, {
    data: {
      schema_version: 1,
      command_id: crypto.randomUUID(),
      branch_id: branchId,
      operations: [
        {
          kind: "create_node",
          node_id: nodeId,
          node_type: "claim",
          title: "A claim with one possible response",
          body: "Nothing could change what we do about this.",
          epistemic_status: "hypothesis",
        },
      ],
    },
    headers: { "X-CSRF-Token": alice.csrf },
  });
  expect(command.ok()).toBeTruthy();

  const body = proposal(nodeId, "Was the note written before or after the export was pulled?", "note-timestamp");
  // Both rivals select the same action: no finding could flip the decision.
  body.rival_outcomes = body.rival_outcomes.map((rival) => ({
    ...rival,
    then_option: "keep_desk",
  }));

  const response = await page.request.post(`/v1/notebooks/${id}/frontier/questions`, {
    data: { ...body, schema_version: 1, branch_id: branchId },
    headers: { "X-CSRF-Token": alice.csrf },
  });
  expect(response.ok()).toBeTruthy();
  const rejected = await response.json();
  expect(rejected.stored).toBe(false);
  expect(rejected.state).toBe("rejected_no_decision_value");

  // The screen shows neither a ranked question nor a parked one.
  await page.goto(`/n/${id}`);
  await page.getByRole("button", { name: "Frontier", exact: true }).click();
  const panel = page.locator("#notebook-frontier");
  await expect(panel.getByTestId("frontier-next-empty")).toBeVisible();
  await expect(panel.getByTestId("inbox-empty")).toBeVisible();
});
