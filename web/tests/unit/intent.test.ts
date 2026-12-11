import { describe, expect, it } from "vitest";
import { ENTRY_ROUTES, routeSpec } from "../../src/domain/entryRoutes";
import {
  INTENT_LIMITS,
  INTENT_PATHS,
  INTENT_PATH_LABEL,
  emptyIntentDraft,
  intentFieldsOf,
  intentSummary,
  nextQuestion,
  parseEvidence,
  returnDelta,
  validateDraft,
  type Intent,
} from "../../src/domain/intent";
import { projectGraph } from "../../src/domain/project";
import { seedEdges, seedNodes } from "../../src/domain/seed";

/** UX-01: the intent is a promise about the work, declared before it starts. */

function storedIntent(overrides: Partial<Intent> = {}): Intent {
  return {
    path: "workflow",
    decision: "Release or hold an invoice exception?",
    decision_owner: "AP desk lead",
    evidence: ["Three exception logs", "One operator interview"],
    day_end_artifact: "A one-page release rule",
    start_mode: "sample",
    pack_id: "ap-exception",
    source_id: null,
    created_at: "2026-12-10T09:00:00Z",
    updated_at: "2026-12-10T09:00:00Z",
    seen_branch_id: null,
    seen_rev: null,
    seen_run_id: null,
    seen_at: null,
    ...overrides,
  };
}

describe("evidence parsing", () => {
  it("drops blank lines and keeps what was written in order", () => {
    expect(parseEvidence("first\n\n   \nsecond \n third")).toEqual([
      "first",
      "second",
      "third",
    ]);
  });

  it("keeps a ninth line and an over-long line so the form can report them", () => {
    const nine = Array.from({ length: INTENT_LIMITS.evidence + 1 }, (_, index) =>
      "item " + (index + 1),
    );
    const long = "e".repeat(INTENT_LIMITS.evidenceItem + 1);
    // Nothing is silently dropped or truncated: the validator refuses them.
    expect(parseEvidence(nine.join("\n"))).toHaveLength(9);
    expect(parseEvidence(long)).toEqual([long]);
    const tooMany = validateDraft({
      ...emptyIntentDraft("workflow"),
      decision: "Release or hold?",
      decision_owner: "AP desk lead",
      day_end_artifact: "A release rule",
      evidenceText: nine.join("\n"),
    });
    expect(tooMany.ok).toBe(false);
    expect(tooMany.errors.evidence).toContain("at most 8");
    const tooLong = validateDraft({
      ...emptyIntentDraft("workflow"),
      decision: "Release or hold?",
      decision_owner: "AP desk lead",
      day_end_artifact: "A release rule",
      evidenceText: long,
    });
    expect(tooLong.ok).toBe(false);
    expect(tooLong.errors.evidence).toContain("500");
  });
});

describe("the intent form", () => {
  it("requires a decision, its owner and the artifact", () => {
    const check = validateDraft(emptyIntentDraft("workflow"));
    expect(check.ok).toBe(false);
    expect(check.errors.decision).toBeTruthy();
    expect(check.errors.decision_owner).toBeTruthy();
    expect(check.errors.day_end_artifact).toBeTruthy();
    expect(check.message).toContain("decision");
    expect(check.message).toContain("owner");
    expect(check.message).toContain("artifact");
  });

  it("refuses a field over the server bound instead of trimming it", () => {
    const check = validateDraft({
      ...emptyIntentDraft("offer"),
      decision: "d".repeat(INTENT_LIMITS.decision + 1),
      decision_owner: "o".repeat(INTENT_LIMITS.decision_owner + 1),
      day_end_artifact: "a".repeat(INTENT_LIMITS.day_end_artifact + 1),
    });
    expect(check.ok).toBe(false);
    expect(check.errors.decision).toContain(String(INTENT_LIMITS.decision + 1));
    expect(check.errors.decision_owner).toContain(String(INTENT_LIMITS.decision_owner + 1));
    expect(check.errors.day_end_artifact).toContain(String(INTENT_LIMITS.day_end_artifact + 1));
  });

  it("turns a complete draft into the wire fields the API accepts", () => {
    const fields = intentFieldsOf(
      {
        ...emptyIntentDraft("role"),
        decision: "  Hire a first clerk?  ",
        decision_owner: " Owner ",
        evidenceText: "Two trial closes\n\nOne interview",
        day_end_artifact: " A role card ",
        start_mode: "private",
      },
      { pack_id: "accounts-payable" },
    );
    expect(fields).toEqual({
      path: "role",
      decision: "Hire a first clerk?",
      decision_owner: "Owner",
      evidence: ["Two trial closes", "One interview"],
      day_end_artifact: "A role card",
      start_mode: "private",
      pack_id: "accounts-payable",
      source_id: null,
    });
  });
});

describe("path labels", () => {
  it("uses one wording for the three entry routes and the three intent paths", () => {
    expect(routeSpec("role").label).toBe("Understand a role");
    expect(routeSpec("operation").label).toBe("Fix a workflow");
    expect(routeSpec("business").label).toBe("Test an offer");
    expect(INTENT_PATHS).toEqual(["role", "workflow", "offer"]);
    expect(INTENT_PATH_LABEL.role).toBe(routeSpec("role").label);
    expect(INTENT_PATH_LABEL.workflow).toBe(routeSpec("operation").label);
    expect(INTENT_PATH_LABEL.offer).toBe(routeSpec("business").label);
    expect(ENTRY_ROUTES.map((route) => route.intentPath)).toEqual([
      "role",
      "workflow",
      "offer",
    ]);
    expect(new Set(ENTRY_ROUTES.map((route) => route.label)).size).toBe(3);
  });

  it("gives every path a one-line promise", () => {
    for (const route of ENTRY_ROUTES) {
      expect(route.promise.length).toBeGreaterThan(20);
      expect(route.promise).not.toBe(route.prompt);
    }
  });
});

describe("the case-brief summary", () => {
  it("never invents an intent for a legacy board", () => {
    expect(intentSummary(null)).toBe("No intent yet — state the decision");
  });

  it("names the path, decision, owner, artifact, evidence count and start mode", () => {
    const summary = intentSummary(storedIntent());
    expect(summary).toContain("Fix a workflow");
    expect(summary).toContain("Release or hold an invoice exception?");
    expect(summary).toContain("Owner: AP desk lead");
    expect(summary).toContain("Artifact: A one-page release rule");
    expect(summary).toContain("Evidence: 2 items");
    expect(summary).toContain("Start: A sample case");
  });
});

describe("the return delta", () => {
  const marker = storedIntent({
    seen_at: "2026-12-10T10:00:00Z",
    seen_branch_id: "br_base",
    seen_rev: 4,
    seen_run_id: "run_1",
  });

  it("says nothing changed when the branch, revision and run all match", () => {
    const delta = returnDelta({
      intent: marker,
      branchId: "br_base",
      rev: 4,
      runId: "run_1",
    });
    expect(delta.changed).toBe(false);
    expect(delta.revChanged).toBe(false);
    expect(delta.runChanged).toBe(false);
    expect(delta.lines).toEqual([]);
  });

  it("names a moved revision", () => {
    const delta = returnDelta({
      intent: marker,
      branchId: "br_base",
      rev: 5,
      runId: "run_1",
    });
    expect(delta.changed).toBe(true);
    expect(delta.revChanged).toBe(true);
    expect(delta.branchChanged).toBe(false);
    expect(delta.lines.join(" ")).toContain("Revision moved: 4 → 5");
  });

  it("names a different frozen run and a different branch", () => {
    const delta = returnDelta({
      intent: marker,
      branchId: "br_child",
      rev: 4,
      runId: "run_2",
    });
    expect(delta.branchChanged).toBe(true);
    expect(delta.runChanged).toBe(true);
    expect(delta.lines.join(" ")).toContain("Frozen run changed: run_1 → run_2");
  });

  it("has no return state without a seen marker", () => {
    expect(
      returnDelta({ intent: storedIntent(), branchId: "br_base", rev: 9, runId: "run_1" })
        .changed,
    ).toBe(false);
    expect(returnDelta({ intent: null, branchId: "br_base", rev: 9, runId: null }).changed).toBe(
      false,
    );
  });
});

describe("the next unanswered question", () => {
  it("takes the first projection diagnostic that names a card", () => {
    const nodes = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, batchSize: 0 } } : node,
    );
    const projection = projectGraph(nodes, seedEdges, 6);
    expect(projection.diagnostics.length).toBeGreaterThan(0);
    const question = nextQuestion({
      diagnostics: projection.diagnostics,
      nodes,
      evidence: ["Three exception logs"],
    });
    expect(question).toContain("Print labels");
  });

  it("asks which record comes first when no evidence is held", () => {
    const empty = projectGraph([], [], 6);
    expect(
      nextQuestion({ diagnostics: empty.diagnostics, nodes: [], evidence: [] }),
    ).toBe("Which record will you check first?");
  });

  it("asks the fork question once evidence exists", () => {
    const empty = projectGraph([], [], 6);
    expect(
      nextQuestion({ diagnostics: empty.diagnostics, nodes: [], evidence: ["One record"] }),
    ).toBe("Do the numbers survive an edit on a fork?");
  });
});
