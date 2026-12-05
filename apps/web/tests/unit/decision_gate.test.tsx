/**
 * The release gate screen: an unverified benefit must never look like a number.
 *
 * @vitest-environment jsdom
 *
 * Every case here is a hand-written payload rather than one fetched from the server,
 * because the assertions are about what the *screen* does with a given state. Four of
 * them are the ticket's own distinctions, each of which a naive render would blur:
 *
 * 1. an unverified field benefit renders **no figure at all**, not a zero and not a
 *    dash that a reader could mistake for "about nothing";
 * 2. an ineligible option keeps its row and shows the reason, rather than being
 *    dropped from a list that would then hide that it was considered;
 * 3. a decline is a button and a recorded outcome, not an absence — and after either
 *    outcome the conclusion in force is what the record says it is;
 * 4. the control branch says the machinery ran and executed nothing, which is
 *    different from saying nothing happened.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { DecisionCase, DecisionField } from "../../src/api/client";
import { DecisionCaseView, FieldBenefitLine } from "../../src/notebook/DecisionGate";

function field(overrides: Partial<DecisionField> = {}): DecisionField {
  return {
    state: "unverified",
    verified: false,
    reason: "no_adjudicated_field_sample",
    adjudicated_sample: null,
    value: null,
    unit: null,
    blocker: true,
    ...overrides,
  };
}

function card(overrides: Partial<DecisionCase> = {}): DecisionCase {
  const base: DecisionCase = {
    case_id: "decision.exception-doubled",
    kind: "changed_unit_economics",
    label: "The field doubles exception time and the decision reopens",
    aim: "Decide whether the intake day is launched at eighteen reviewer minutes.",
    note: "",
    baseline: {
      scenario: "week",
      currency: "CAD",
      net: "9.00",
      cash_net: "9.00",
      conclusion: "surplus",
      accrual: {
        totals: { revenue: "144.00", costs: "135.00", net: "9.00" },
        charges: [{ label: "fee_revenue", amount: "144.00", currency: "CAD" }],
      },
      cash: { totals: { revenue: "144.00", costs: "135.00", net: "9.00" } },
    },
    observed_period: {
      net: "-18.00",
      conclusion: "shortfall",
      delta: "-27.00",
      accrual: { totals: { net: "-18.00" } },
    },
    alternatives: [
      {
        alternative_id: "alt.current",
        label: "Keep the intake desk as it runs today",
        kind: "current_workflow",
        transformation: "none",
        payer: "paying-firm",
        actor: "intake-desk",
        net_benefit: "51.00",
        currency: "CAD",
        eligible: true,
        ineligible_because: [],
        rank: 1,
        controls: [
          {
            right: "regulated_sign_off",
            holder: "reviewer",
            preserved: true,
            veto: true,
            ref: "L-TERMS",
            removable: false,
          },
        ],
        quality_floor: {
          basis: "regulated_sign_off_preserved",
          statement: "The reviewer clears the packet.",
          ref: "L-TERMS",
        },
        flipping_assumption: "The desk stops being the decision only if its margin goes negative.",
      },
      {
        alternative_id: "alt.blocked",
        label: "Automate without the sign-off",
        kind: "incumbent_adjustment",
        transformation: "standardizing",
        payer: "paying-firm",
        actor: "intake-desk",
        net_benefit: "240.00",
        currency: "CAD",
        eligible: false,
        ineligible_because: ["control_right_violated"],
        rank: 2,
        controls: [],
        quality_floor: { basis: "none_declared", statement: "none", ref: "" },
        flipping_assumption: "A regulator permits an automated attestation.",
      },
    ],
    demand: {
      decision: "established",
      established: true,
      ceiling: "verified_observation",
      effective_status: "hypothesis",
      precedent_contribution: "none",
      refused: [
        {
          code: "precedent_is_not_paying_demand",
          ref: "precedent.northgate-intake",
          message: "Another setting is not this segment's money.",
        },
      ],
    },
    challenge: {
      naive_net: "36.00",
      disciplined_net: "-21.00",
      difference: "57.00",
      overturned: true,
      sign_off_labour: "30.00",
      exception_labour: "27.00",
      flipping_assumption: "Both omissions are needed to overturn it.",
      scope: "the intake day",
    },
    experiment: {
      case_id: "exp.intake.sameday",
      label: "Same-day completeness confirmation, two desks",
      state: "stopped",
      decision: "satisfied",
      satisfied: true,
      committed: "240.00",
      interest_contribution: "none",
      transport: "none",
    },
    capacity: null,
    constraint: null,
    decision: {
      decision_id: "decision.exception-doubled.decision",
      statement: "The intake day returns a small surplus at eighteen minutes.",
      effective_statement: "The intake day returns a small surplus at eighteen minutes.",
      state: "proposed",
      head_revision: 1,
      proposed_statement:
        "Revised after field-log/2026-12-05/Z-114 on 2026-12-05: 27.00 -> 54.00.",
      proposed_revision: 2,
      accepted_by: "",
      awaiting_acceptance: true,
      because: "field.Z-114 moved 1 figure(s) this conclusion is worded about",
    },
    field_benefit: field(),
    launch: {
      launch_recommendations: 0,
      recommended: null,
      recommended_label: null,
      recommended_net: null,
      considered: 3,
      passing: [],
      refused: { "alt.current": ["shortfall"] },
      current_rank: 1,
      current_eligible: true,
    },
    reopening: {
      observation: {
        observation_id: "field.Z-114.exception-minutes",
        observed_on: "2026-12-05",
        input_id: "exception_minutes",
        unit: "minute",
        declared: "18",
        observed: "36",
        multiple: "2",
        ref: "field-log/2026-12-05/Z-114",
        statement: "Both exceptions needed thirty-six minutes each.",
        changed: true,
      },
      version_before: 1,
      version_after: 2,
      recomputed: ["rework_labor"],
      unchanged: ["desk_labor", "revenue"],
      moved: ["rework_labor"],
      moved_figures: [
        {
          node_id: "rework_labor",
          label: "Exception review labour",
          formula_id: "labor.cost",
          currency: "CAD",
          before: "27.00",
          after: "54.00",
          before_revision: 1,
          after_revision: 2,
        },
      ],
      reopened: true,
      executed: 1,
      baseline_preserved: true,
      baseline_digest: "digest",
      counter: { visited: 16, recomputed: 1, presentation: 0 },
      claims: [],
      message: "recomputed 1 formula(s)",
    },
    launch_blockers: ["shortfall"],
    benefit_blockers: ["no_adjudicated_field_sample"],
    blockers: ["shortfall", "no_adjudicated_field_sample"],
    launch_verdict: "refused",
    benefit_verdict: "unverified",
    formulas: ["labor.cost", "period.total"],
  };
  return { ...base, ...overrides };
}

describe("an unverified field benefit", () => {
  it("renders no figure at all and names the missing sample", () => {
    render(<FieldBenefitLine benefit={field()} />);
    const line = screen.getByTestId("decision-field-benefit");
    expect(line).toHaveAttribute("data-state", "unverified");
    expect(line).toHaveAttribute("data-value", "none");
    expect(line).toHaveTextContent("no adjudicated field sample");
    expect(line).toHaveTextContent("no saving is claimed");
    // No number anywhere in the line: a zero or a dash would read as a measurement.
    expect(line.textContent).not.toMatch(/\d+\.\d{2}/);
  });

  it("renders the figure and the sample when it is verified", () => {
    render(
      <FieldBenefitLine
        benefit={field({
          state: "verified",
          verified: true,
          reason: "",
          adjudicated_sample: "Priya Raman",
          value: "18",
          unit: "completion",
          blocker: false,
        })}
      />,
    );
    const line = screen.getByTestId("decision-field-benefit");
    expect(line).toHaveAttribute("data-state", "verified");
    expect(line).toHaveTextContent("18 completion");
    expect(line).toHaveTextContent("Priya Raman");
  });
});

describe("the decision case", () => {
  it("keeps an ineligible option on the page with the reason it cannot be chosen", () => {
    render(<DecisionCaseView card={card()} />);
    const blocked = screen.getByTestId("decision-alt-alt.blocked");
    expect(blocked).toHaveAttribute("data-eligible", "false");
    expect(blocked).toHaveTextContent("control right violated");
    // The row survives: dropping it would hide that the option was considered.
    const eligible = screen.getByTestId("decision-alt-alt.current");
    expect(eligible).toHaveAttribute("data-eligible", "true");
    expect(eligible).toHaveTextContent("51.00");
    expect(eligible).toHaveAttribute("data-rights", "regulated_sign_off");
  });

  it("says zero recommendations rather than naming a least-bad option", () => {
    render(<DecisionCaseView card={card()} />);
    const launch = screen.getByTestId("decision-launch");
    expect(launch).toHaveAttribute("data-verdict", "refused");
    expect(launch).toHaveTextContent("0 recommendation(s)");
    expect(launch).toHaveTextContent("none is recommended");
  });

  it("shows both figures and both revisions of a moved branch", () => {
    render(<DecisionCaseView card={card()} />);
    const moved = screen.getByTestId("decision-moved-rework_labor");
    expect(moved).toHaveTextContent("27.00");
    expect(moved).toHaveTextContent("54.00");
    expect(moved).toHaveTextContent("v1 → v2");
    expect(moved).toHaveAttribute("data-revision", "2");
    // The sibling that did not recompute is named as unchanged, not omitted.
    expect(screen.getByTestId("decision-reopening")).toHaveTextContent("desk_labor");
    expect(screen.getByTestId("decision-reopening")).toHaveTextContent("Reopened");
  });

  it("states the baseline was preserved as a comparison, not a promise", () => {
    render(<DecisionCaseView card={card()} />);
    const preserved = screen.getByTestId("decision-baseline-preserved");
    expect(preserved).toHaveAttribute("data-preserved", "true");
    expect(preserved).toHaveTextContent("byte-identical");
  });

  it("shows the dated observation with its date and the multiple it represents", () => {
    render(<DecisionCaseView card={card()} />);
    const date = screen.getByTestId("decision-observation-date");
    expect(date).toHaveTextContent("2026-12-05");
    expect(date).toHaveTextContent("18 → 36");
    expect(date).toHaveTextContent("2");
  });

  it("offers both outcomes while the proposal is open", async () => {
    const onDecide = vi.fn();
    render(<DecisionCaseView card={card()} onDecide={onDecide} />);
    await userEvent.click(screen.getByTestId("decision-accept"));
    expect(onDecide).toHaveBeenCalledWith("accept");
    await userEvent.click(screen.getByTestId("decision-decline"));
    expect(onDecide).toHaveBeenCalledWith("reject");
  });

  it("shows the conclusion in force as unchanged while a revision is proposed", () => {
    render(<DecisionCaseView card={card()} />);
    expect(screen.getByTestId("decision-state")).toHaveTextContent("Awaiting a person");
    expect(screen.getByTestId("decision-statement")).toHaveTextContent(
      "The intake day returns a small surplus at eighteen minutes.",
    );
    // The proposal is separate and labelled by revision, so a reader can tell the
    // two apart without reading the sentence for a difference.
    expect(screen.getByTestId("decision-proposal")).toHaveTextContent(
      "Proposed at revision 2",
    );
  });

  it("renders a declined decision with no buttons and no proposal", () => {
    render(
      <DecisionCaseView
        card={card({
          decision: {
            ...card().decision,
            state: "rejected",
            proposed_statement: null,
            proposed_revision: null,
            awaiting_acceptance: false,
            because: "the reading is one desk; declined by Accounting partner",
          },
        })}
      />,
    );
    expect(screen.getByTestId("decision-state")).toHaveTextContent("Declined");
    expect(screen.queryByTestId("decision-proposal")).toBeNull();
    expect(screen.queryByTestId("decision-accept")).toBeNull();
    expect(screen.queryByTestId("decision-decline")).toBeNull();
    expect(screen.getByTestId("decision-statement")).toHaveTextContent(
      "The intake day returns a small surplus at eighteen minutes.",
    );
  });

  it("reports a control branch as executed-nothing rather than nothing-happened", () => {
    const control = card({
      case_id: "decision.unchanged-control",
      kind: "unchanged_control",
      decision: {
        ...card().decision,
        state: "accepted",
        accepted_by: "Accounting partner",
        proposed_statement: null,
        proposed_revision: null,
        awaiting_acceptance: false,
      },
      reopening: {
        ...card().reopening!,
        observation: {
          ...card().reopening!.observation,
          observed: "4",
          declared: "4",
          multiple: "1",
          changed: false,
        },
        recomputed: [],
        unchanged: ["desk_labor", "revenue", "rework_labor"],
        moved: [],
        moved_figures: [],
        reopened: false,
        executed: 0,
        version_after: 1,
        counter: { visited: 16, recomputed: 0, presentation: 0 },
      },
    });
    render(<DecisionCaseView card={control} />);
    const reopening = screen.getByTestId("decision-reopening");
    expect(reopening).toHaveTextContent("Nothing moved");
    expect(reopening).toHaveTextContent("executed 0 formula(s)");
    expect(reopening).toHaveTextContent("recomputed nothing");
    expect(screen.getByTestId("decision-baseline-preserved")).toHaveAttribute(
      "data-preserved",
      "true",
    );
  });

  it("names an unrepresentable constraint as unattainable rather than expensive", () => {
    render(
      <DecisionCaseView
        card={card({
          kind: "hard_constraint",
          constraint: {
            right: "regulated_sign_off",
            holder: "reviewer",
            removable: false,
            removal_refused: true,
            refusal_code: "invalid_operation",
            refusal: "regulated_sign_off cannot be recorded as removed",
            no_price_lifts_it:
              "a control right is not a cost line: no fee, discount or volume makes a regulated sign-off somebody else's to hold, so the alternative that removes it is not cheaper — it is unattainable",
          },
        })}
      />,
    );
    const constraint = screen.getByTestId("decision-constraint");
    expect(constraint).toHaveTextContent("regulated sign off");
    expect(constraint).toHaveTextContent("no fee, discount or volume");
    expect(constraint).toHaveTextContent("unattainable");
  });

  it("lists every blocker on the case, including the benefit one", () => {
    render(<DecisionCaseView card={card()} />);
    const blockers = screen.getByTestId("decision-blockers");
    expect(blockers).toHaveTextContent("shortfall");
    expect(blockers).toHaveTextContent("no adjudicated field sample");
  });
});
