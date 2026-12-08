import { describe, expect, it } from "vitest";
import type { DecisionRun, Trial } from "../../src/api/client";
import { returnVisitOf, type BranchSnapshot } from "../../src/domain/returnVisit";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardNode } from "../../src/domain/types";

function trial(overrides: Partial<Trial> = {}): Trial {
  return {
    id: "trial_1",
    blueprint_id: "bp_1",
    decision_run_id: "run_1",
    basis: "operator_replay",
    owner_role: "Shop owner",
    question: "Does cheaper stock keep the two-day promise?",
    eligible: "Standard-stock orders",
    excluded: "Rush orders",
    sample_rule: "Next consecutive orders",
    prediction: "Contribution rises; the promise does not change.",
    rival: "The cheaper stock arrives late.",
    measures: ["weekly_contribution"],
    stop_if: "Any late delivery",
    observed: "6 orders: 5 on time, contribution +CAD 12.",
    operator_verdict: "revise",
    next_review: "2026-12-20",
    approver: "Shop owner",
    stopper: "Shop owner",
    period: "one week",
    exception_handling: "Return any late order to the previous supplier.",
    rollback: "Switch the supplier back.",
    controls_complete: true,
    created_at: "2026-12-07T10:00:00Z",
    updated_at: "2026-12-07T11:00:00Z",
    ...overrides,
  };
}

function run(overrides: Partial<DecisionRun> = {}): DecisionRun {
  return {
    id: "run_1",
    blueprint_id: "bp_1",
    baseline_branch_id: "br_base",
    baseline_rev: 2,
    candidate_branch_id: "br_child",
    candidate_rev: 1,
    metric: "weekly_contribution_delta",
    engine_version: "serial-week/1",
    output: { verdict: "right", comparable: true },
    baseline_snapshot: null,
    candidate_snapshot: null,
    contract: null,
    evidence_manifest: null,
    case_set: [6],
    input_fingerprint: "a".repeat(64),
    policy_version: "axiom-run-policy/1",
    created_at: "2026-12-07T10:00:00Z",
    ...overrides,
  };
}

function withMaterials(cents: number): BoardNode[] {
  return seedNodes.map((node) =>
    node.id === "print" ? { ...node, data: { ...node.data, unitCents: cents } } : node,
  );
}

function branch(id: string, rev: number, nodes: BoardNode[]): BranchSnapshot {
  return { id, rev, nodes, edges: seedEdges, requestedUnits: 6 };
}

describe("return visit", () => {
  it("says so when nothing has been tested", () => {
    const visit = returnVisitOf({ trials: [], runs: [], branches: {} });
    expect(visit.question).toBe("What changed since your last test?");
    expect(visit.entries).toEqual([]);
    expect(visit.summary).toContain("No test has been declared");
  });

  it("keeps the frozen prediction and reports an unchanged recommendation", () => {
    const visit = returnVisitOf({
      trials: [trial()],
      runs: [run()],
      branches: {
        br_base: branch("br_base", 2, seedNodes),
        br_child: branch("br_child", 1, withMaterials(2000)),
      },
    });
    expect(visit.entries).toHaveLength(1);
    const entry = visit.entries[0];
    expect(entry.frozenVerdict).toBe("right");
    expect(entry.currentVerdict).toBe("right");
    expect(entry.changed).toBe(false);
    expect(entry.inputsMoved).toBe(false);
    expect(visit.summary).toContain("0 where the recommendation changed");
  });

  it("shows the recommendation moving when the inputs changed the answer", () => {
    const visit = returnVisitOf({
      trials: [trial()],
      runs: [run()],
      branches: {
        // The fork now costs more than the baseline, so the other side wins.
        br_base: branch("br_base", 3, seedNodes),
        br_child: branch("br_child", 2, withMaterials(3700)),
      },
    });
    const entry = visit.entries[0];
    expect(entry.frozenVerdict).toBe("right");
    expect(entry.currentVerdict).toBe("left");
    expect(entry.changed).toBe(true);
    expect(entry.inputsMoved).toBe(true);
    expect(visit.changed).toBe(1);
  });

  it("does not claim a change it cannot recompute", () => {
    const visit = returnVisitOf({
      trials: [trial()],
      runs: [run()],
      branches: { br_base: branch("br_base", 2, seedNodes) },
    });
    const entry = visit.entries[0];
    expect(entry.currentVerdict).toBeNull();
    expect(entry.changed).toBe(false);
  });

  it("reads a verdict that an older run stored as an object", () => {
    const visit = returnVisitOf({
      trials: [trial({ decision_run_id: "run_1" })],
      runs: [run({ output: { verdict: { verdict: "tradeoff" } } })],
      branches: {},
    });
    expect(visit.entries[0].frozenVerdict).toBe("tradeoff");
  });

  it("keeps a trial that was declared without a frozen run", () => {
    const visit = returnVisitOf({
      trials: [trial({ decision_run_id: null, observed: null })],
      runs: [],
      branches: {},
    });
    expect(visit.entries[0].run).toBeNull();
    expect(visit.entries[0].frozenVerdict).toBeNull();
    expect(visit.summary).toContain("1 test");
  });
});
