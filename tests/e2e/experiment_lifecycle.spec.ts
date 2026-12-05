/**
 * M6.5 — a bounded field experiment is reachable, and its gate reads on screen.
 *
 * The acceptance suite proves the lifecycle and the paid-commitment gate over the
 * module and over HTTP; this spec proves a person can reach them. Three things only a
 * browser can establish:
 *
 * 1. the screen is reachable from the primary navigation (an orphan route would pass
 *    every API test — the rule the frontier, debate and scenario routes follow);
 * 2. the state a test is in is legible, including the two cases a naive build drops: a
 *    **draft** (no owner, or no authorization) reads as a draft rather than as a
 *    failure, and a **closed-for-review** record names the rule that breached;
 * 3. the gate's refusal is visible as such: three accepted invitations render as
 *    interest, and the funded case renders with a payment beside it — the difference
 *    this ticket exists for is a thing on screen rather than a paragraph in a schema.
 *
 * The last block reads the same cards from the API and compares, so a screen that
 * formatted its own story could not pass.
 */
import { test, expect } from "./fixtures";

type ExperimentRecord = {
  state: string;
  terminal: boolean;
  draft_reasons: string[];
  attached: Array<{ reading_id: string }>;
  closure: { reason: string; reading_ref: string } | null;
  spend: string;
  breach: { reason: string; observed: string; limit: string } | null;
};

type Commitment = {
  decision: string;
  satisfied: boolean;
  accepted: Array<{ payment_id: string; state: string; amount: string }>;
  refused: Array<{ code: string; kind: string; ref: string; state: string }>;
  interest_contribution: string;
  outcome_contribution: string;
};

type Card = {
  case_id: string;
  transport: string;
  declaration: {
    label: string;
    owner: { person: string } | null;
    rival_predictions: Array<{ prediction_id: string; implies: string }>;
    stop_rules: Array<{ kind: string }>;
  };
  record: ExperimentRecord;
  commitment: Commitment;
  trace: Array<{ step: string; state: string; refused: string | null }>;
};

type List = { items: Card[]; counts: Record<string, number>; transport: string };

test("a field experiment is reachable, and its funding gate reads on screen", async ({
  page,
  alice,
}) => {
  await page.goto("/");

  // Reachable from the primary navigation, not only from a typed URL.
  await page.getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Experiments" })
    .click();
  await expect(page).toHaveURL(/\/experiments$/);
  await expect(page.getByRole("heading", { level: 1, name: "Experiments" })).toBeVisible();

  const screenRoot = page.getByTestId("experiment-card");
  await expect(screenRoot).toBeVisible({ timeout: 20_000 });

  // The counts line states the transport, which is the "no external communication"
  // claim as a reader sees it rather than as a test asserts it.
  const counts = page.getByTestId("experiment-counts");
  await expect(counts).toContainText("12 case(s)", { timeout: 20_000 });
  await expect(counts).toContainText("transport none");

  // The funded case: a payment beside the gate, and the state is stopped.
  await page.getByTestId("experiment-pick-exp.intake.sameday").click();
  const funded = page.getByTestId("experiment-case-exp.intake.sameday");
  await expect(funded).toHaveAttribute("data-state", "stopped");
  await expect(funded).toHaveAttribute("data-gate", "satisfied");
  await expect(page.getByTestId("experiment-gate-decision")).toContainText("Funded");
  await expect(page.getByTestId("experiment-payment-pay.1")).toContainText("240.00");
  await expect(page.getByTestId("experiment-payment-pay.1")).toContainText(
    "commitment",
  );

  // The interest-only case: three yeses, no money, and the screen says so.
  await page.getByTestId("experiment-pick-exp.intake.interest-only").click();
  const interest = page.getByTestId("experiment-case-exp.intake.interest-only");
  await expect(interest).toHaveAttribute("data-gate", "interest_only");
  await expect(page.getByTestId("experiment-gate-decision")).toContainText(
    "Interest only",
  );
  await expect(page.getByTestId("experiment-gate-decision")).toContainText(
    "interest is not a paid commitment",
  );
  await expect(page.getByTestId("experiment-invitation-i.1")).toContainText("interest");
  await expect(page.getByTestId("experiment-invitation-i.1")).toContainText(
    "not a payment",
  );

  // A draft reads as a draft, with the precondition it is missing named.
  await page.getByTestId("experiment-pick-exp.intake.draft-no-owner").click();
  const draft = page.getByTestId("experiment-case-exp.intake.draft-no-owner");
  await expect(draft).toHaveAttribute("data-state", "draft");
  await expect(page.getByTestId("experiment-state")).toContainText("Draft");
  await expect(page.getByTestId("experiment-state")).toContainText(
    "no owner is accountable",
  );
  await expect(page.getByTestId("experiment-owner")).toContainText("no owner");
  // And the refused start is on the trace rather than omitted.
  await expect(page.getByTestId("experiment-step-1")).toHaveAttribute(
    "data-refused",
    "true",
  );

  // A breached stop rule closed the test for review, and names the rule and reading.
  await page.getByTestId("experiment-pick-exp.intake.cost-breach").click();
  const breached = page.getByTestId("experiment-case-exp.intake.cost-breach");
  await expect(breached).toHaveAttribute("data-state", "closed_for_review");
  await expect(page.getByTestId("experiment-state")).toContainText(
    "Closed for review",
  );
  await expect(page.getByTestId("experiment-state")).toContainText(
    "cost ceiling breached",
  );
  await expect(page.getByTestId("experiment-breach")).toContainText("135.00");
  await expect(page.getByTestId("experiment-breach")).toContainText("r.3");
  await expect(page.getByTestId("experiment-reading-r.3")).toHaveAttribute(
    "data-breached",
    "true",
  );

  // The API agrees with the page: the same cards, read directly, so a screen that
  // formatted its own numbers could not pass.
  const response = await page.request.get("/v1/experiments");
  expect(response.ok()).toBe(true);
  const listing = (await response.json()) as List;
  expect(listing.transport).toBe("none");
  expect(listing.items.length).toBe(12);

  const interestCard = listing.items.find(
    (item) => item.case_id === "exp.intake.interest-only",
  )!;
  expect(interestCard.commitment.decision).toBe("interest_only");
  expect(interestCard.commitment.satisfied).toBe(false);
  expect(interestCard.commitment.accepted).toEqual([]);
  expect(interestCard.commitment.interest_contribution).toBe("none");
  expect(
    interestCard.commitment.refused.filter((item) => item.kind === "invitation").length,
  ).toBe(3);

  const draftCard = listing.items.find(
    (item) => item.case_id === "exp.intake.draft-no-owner",
  )!;
  expect(draftCard.record.state).toBe("draft");
  expect(draftCard.record.draft_reasons).toEqual(["missing_owner"]);
  expect(draftCard.record.attached).toEqual([]);

  const breachCard = listing.items.find(
    (item) => item.case_id === "exp.intake.cost-breach",
  )!;
  expect(breachCard.record.state).toBe("closed_for_review");
  expect(breachCard.record.closure?.reason).toBe("cost_ceiling_breached");
  expect(breachCard.record.closure?.reading_ref).toBe("r.3");
  expect(breachCard.record.breach?.observed).toBe("135.00");
  expect(breachCard.record.breach?.limit).toBe("120.00");
  expect(breachCard.commitment.satisfied).toBe(true);
});
