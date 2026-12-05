/**
 * The experiment screen: interest and funding must never look alike.
 *
 * @vitest-environment jsdom
 *
 * Every case here is a hand-written payload rather than one fetched from the server,
 * because the assertions are about what the *screen* does with a given state: a draft
 * must read as a draft and not as a failure, a closed-for-review record must name the
 * rule that fired, and three accepted invitations must not appear anywhere in the
 * funding column.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ExperimentCard as Card } from "../../src/api/client";
import { ExperimentCard, ExperimentCase } from "../../src/notebook/ExperimentCard";

function prediction(id: string, implies: "raise" | "hold" | "fall") {
  return {
    prediction_id: id,
    statement: `Rival ${id} makes its own claim about the comparison.`,
    implies,
    ref: `note/${id}`,
  };
}

function declaration(overrides: Partial<Card["declaration"]> = {}): Card["declaration"] {
  return {
    experiment_id: "exp.test",
    label: "Same-day completeness confirmation",
    question: "Does a same-day confirmation raise completed packets per desk?",
    rival_predictions: [prediction("p.raise", "raise"), prediction("p.hold", "hold")],
    cutoff: {
      at: "2026-12-19T17:00:00-05:00",
      basis: "the two-week window closes at this instant",
      ref: "window/1",
    },
    comparison: {
      dimension: "same_day_completions",
      unit: "completion",
      arm_a: "arm A: same-day desks",
      arm_b: "arm B: next-day desks",
      statement: "Completed packets per desk, one arm against the other.",
    },
    owner: { person: "Dana Whitfield", ref: "people/dw" },
    authorization: {
      granted_by: "Priya Raman",
      scopes: ["spend_budget"],
      ref: "auth/1",
      granted_at: "2026-12-05T09:00:00-05:00",
    },
    budget: {
      max_cost: "240.00",
      currency: "CAD",
      max_attempts: 6,
      max_hours: "40",
    },
    success_boundary: {
      dimension: "same_day_completions",
      unit: "completion",
      threshold: "6",
      comparator: "at_least",
      statement: "The raise prediction is settled if arm A clears six more.",
    },
    stop_rules: [
      {
        kind: "cost_ceiling",
        limit: "240.00",
        unit: "money",
        currency: "CAD",
        reason: "cost_ceiling_breached",
      },
    ],
    rollback: {
      plan: "Return both desks to next-day confirmation and replay the queue.",
      restores: "the next-day confirmation schedule",
      cost: "80.00",
      currency: "CAD",
      ref: "rollback/1",
    },
    declared_sources: ["pilot-desk-log"],
    draft_reasons: [],
    ...overrides,
  };
}

function gate(
  decision: Card["commitment"]["decision"],
  overrides: Partial<Card["commitment"]> = {},
): Card["commitment"] {
  return {
    decision,
    satisfied: decision === "satisfied",
    accepted: [],
    refused: [],
    ceiling: decision === "satisfied" ? "sourced_report" : "unknown",
    claimed_status: "hypothesis",
    effective_status: "unknown",
    committed: null,
    collected: null,
    interest_contribution: "none",
    outcome_contribution: "none",
    questions: [],
    notes: [],
    ...overrides,
  };
}

function card(overrides: Partial<Card> = {}): Card {
  return {
    schema_version: 1,
    case_id: "exp.test",
    transport: "none",
    declaration: declaration(),
    record: {
      schema_version: 1,
      experiment_id: "exp.test",
      state: "stopped",
      terminal: true,
      draft_reasons: [],
      started: true,
      attached: [],
      closure: {
        state: "stopped",
        reason: "owner_stopped",
        reading_ref: "",
        because: "the window closed and the owner stopped the test",
      },
      spend: "85.00",
      currency: "CAD",
      budget: declaration().budget,
      breach: null,
    },
    commitment: gate("satisfied"),
    trace: [
      { step: "save", state: "authorized", refused: null, because: "" },
      { step: "start", state: "running", refused: null, because: "" },
      { step: "stop", state: "stopped", refused: null, because: "" },
    ],
    commitment_proof: {
      with_participants: gate("satisfied"),
      payments_only: gate("satisfied"),
      agrees: true,
      interest_contribution: "none",
      outcome_contribution: "none",
    },
    ...overrides,
  };
}

const payment = {
  kind: "payment" as const,
  payment_id: "pay.1",
  payer: "Intake operations budget",
  state: "collected" as const,
  amount: "240.00",
  currency: "CAD",
  ref: "commitment/po-1",
  commitment: true,
  ceiling: "verified_observation",
};

const invitation = (ref: string) => ({
  code: "invitation_is_not_payment",
  kind: "invitation" as const,
  ref,
  state: "accepted",
  message: `${ref} is an invitation in state 'accepted': somebody was asked.`,
});

describe("the experiment screen", () => {
  it("shows a draft as a draft, with the precondition it is missing", () => {
    render(
      <ExperimentCase
        card={card({
          declaration: declaration({
            owner: null,
            draft_reasons: ["missing_owner"],
          }),
          record: {
            ...card().record,
            state: "draft",
            terminal: false,
            started: false,
            closure: null,
            draft_reasons: ["missing_owner"],
            spend: "0.00",
          },
          trace: [
            { step: "save", state: "draft", refused: null, because: "" },
            {
              step: "start",
              state: "draft",
              refused: "missing_owner",
              because: "a draft does not start: missing_owner",
            },
          ],
        })}
      />,
    );

    // A draft is a state, not an error: the screen says which precondition is absent.
    const state = screen.getByTestId("experiment-state");
    expect(state.textContent).toContain("Draft");
    expect(state.textContent).toContain("no owner is accountable");
    expect(screen.getByTestId("experiment-owner").textContent).toContain("no owner");
    // And the refused start is on the trace rather than omitted.
    expect(screen.getByTestId("experiment-step-1").dataset.refused).toBe("true");
    expect(screen.getByTestId("experiment-step-1").textContent).toContain(
      "missing owner",
    );
  });

  it("does not count an accepted invitation as funding", () => {
    render(
      <ExperimentCase
        card={card({
          commitment: gate("interest_only", {
            accepted: [],
            refused: [invitation("i.1"), invitation("i.2"), invitation("i.3")],
            questions: [{ question: "Who committed money to this test?" }],
          }),
        })}
      />,
    );

    const decision = screen.getByTestId("experiment-gate-decision");
    expect(decision.dataset.decision).toBe("interest_only");
    expect(decision.textContent).toContain("Interest only");
    expect(decision.textContent).toContain("interest is not a paid commitment");

    // The invitations are shown as interest, never in the payment column.
    for (const ref of ["i.1", "i.2", "i.3"]) {
      const row = screen.getByTestId(`experiment-invitation-${ref}`);
      expect(row.textContent).toContain("interest");
      expect(row.textContent).toContain("not a payment");
      expect(row.textContent).not.toContain("CAD");
    }
    expect(screen.getByTestId("experiment-gate-contributions").textContent).toContain(
      "interest contribution none",
    );
  });

  it("names the stop rule that closed a test, and the reading that crossed it", () => {
    const breached = {
      rule_kind: "cost_ceiling",
      reason: "cost_ceiling_breached",
      limit: "120.00",
      observed: "135.00",
      unit: "money",
      currency: "CAD",
      reading_ref: "r.3",
    };
    render(
      <ExperimentCase
        card={card({
          record: {
            ...card().record,
            state: "closed_for_review",
            draft_reasons: [],
            attached: [
              {
                reading_id: "r.3",
                source: "pilot-desk-log",
                statement: "Week three cost a further 50.00.",
                spend: "50.00",
                currency: "CAD",
                elapsed_hours: "8",
                error_count: 0,
                attempt: 3,
              },
            ],
            closure: {
              state: "closed_for_review",
              reason: "cost_ceiling_breached",
              reading_ref: "r.3",
              because: "the cost ceiling of 120.00 was crossed at reading r.3",
            },
            breach: breached,
            spend: "135.00",
          },
        })}
      />,
    );

    const state = screen.getByTestId("experiment-state");
    expect(state.textContent).toContain("Closed for review");
    expect(state.textContent).toContain("cost ceiling breached");

    const breach = screen.getByTestId("experiment-breach");
    expect(breach.textContent).toContain("135.00");
    expect(breach.textContent).toContain("120.00");
    expect(breach.textContent).toContain("r.3");

    // The reading that crossed the boundary is marked on its own row.
    expect(screen.getByTestId("experiment-reading-r.3").dataset.breached).toBe("true");
  });

  it("puts a refunded payment in the refused column, not the paid one", () => {
    render(
      <ExperimentCase
        card={card({
          commitment: gate("refused", {
            refused: [
              {
                code: "refunded_is_not_commitment",
                kind: "payment",
                ref: "pay.9",
                state: "refunded",
                message: "pay.9 is a payment in state 'refunded'.",
              },
            ],
          }),
        })}
      />,
    );
    expect(screen.getByTestId("experiment-gate-decision").dataset.decision).toBe(
      "refused",
    );
    const row = screen.getByTestId("experiment-refund-pay.9");
    expect(row.textContent).toContain("refunded");
    expect(row.textContent).toContain("money that came back");
  });

  it("shows the payment, its state and the ceiling it supports", () => {
    render(
      <ExperimentCase
        card={card({ commitment: gate("satisfied", { accepted: [payment] }) })}
      />,
    );
    const row = screen.getByTestId("experiment-payment-pay.1");
    expect(within(row).getByText(/commitment/)).toBeTruthy();
    expect(row.textContent).toContain("240.00");
    expect(row.textContent).toContain("verified_observation");
  });

  it("lists each rival prediction with the side of the comparison it implies", () => {
    render(<ExperimentCase card={card()} />);
    const raise = screen.getByTestId("experiment-prediction-p.raise");
    const hold = screen.getByTestId("experiment-prediction-p.hold");
    expect(raise.dataset.implies).toBe("raise");
    expect(hold.dataset.implies).toBe("hold");
    expect(screen.getByTestId("experiment-stop-rule-cost_ceiling").textContent).toContain(
      "cost ceiling breached",
    );
  });

  it("serves the committed cases from one read and lets a reader pick one", async () => {
    const second = card({
      case_id: "exp.other",
      declaration: declaration({ label: "Three desks say yes, nobody signs" }),
    });
    const client = {
      experiments: vi.fn(async () => ({
        schema_version: 1,
        items: [card(), second],
        counts: {
          cases: 2,
          satisfied: 1,
          interest_only: 1,
          draft: 0,
          closed_for_review: 0,
        },
        transport: "none" as const,
      })),
    };
    render(<ExperimentCard state={{ client } as never} />);

    expect(await screen.findByText(/2 case\(s\)/)).toBeTruthy();
    expect(screen.getByText(/transport\s*none/)).toBeTruthy();
    const chosen = await screen.findByTestId("experiment-case-exp.test");
    expect(within(chosen).getByRole("heading", { level: 3 }).textContent).toContain(
      "Same-day completeness confirmation",
    );

    await userEvent.click(screen.getByTestId("experiment-pick-exp.other"));
    expect(screen.getByTestId("experiment-case-exp.other")).toBeTruthy();
  });

  it("says so plainly when the read fails", async () => {
    const client = {
      experiments: vi.fn(async () => {
        throw new Error("the server is unreachable");
      }),
    };
    render(<ExperimentCard state={{ client } as never} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});
