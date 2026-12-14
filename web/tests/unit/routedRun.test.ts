import { describe, expect, it } from "vitest";
import type { DecisionRun, Trial } from "../../src/api/client";
import { returnVisitOf } from "../../src/domain/returnVisit";
import { ReplayRequestError, evaluateRun, type ReplayRequest } from "../../src/replay/entry";
import {
  ROUTED_ENGINE_VERSION,
  SERIAL_ENGINE_VERSION,
  engineForBoard,
  evaluateRoutedRun,
  baselineStepSeconds,
  caseShiftSentence,
  pinnedNoteOf,
  routedDominance,
} from "../../src/domain/routedRun";
import { toGraphPayload } from "../../src/domain/snapshot";
import { compareEligibility, sideOf } from "../../src/domain/compare";
import { projectRouted, routedCaseCounts } from "../../src/domain/routedProjection";
import type { BoardEdge, BoardNode } from "../../src/domain/types";

/**
 * W2a: a routed board freezes and replays through the same dispatch as a serial
 * one. The hand fixture is the handbook's: ten cases, the old route at 3 reviewer
 * minutes each, reviewer capacity 19 minutes. The old route completes 6 in 18
 * minutes; the routed week (8 standard + 2 exception, authority unknown, held
 * before exception review) releases 8 and holds 2.
 */
function node(id: string, data: Record<string, unknown>, x = 0): BoardNode {
  return { id, type: "card", position: { x, y: 0 }, data: { title: id, ...data } } as BoardNode;
}

function edge(id: string, source: string, target: string, sourceHandle = "volume_out"): BoardEdge {
  return { id, source, target, sourceHandle, targetHandle: "volume_in", relation: "flows_to" } as BoardEdge;
}

type Options = {
  reviewerSeconds?: number;
  currency?: "CAD" | "USD";
  baselineSeconds?: number | null;
  rate?: number;
};

function routedBoard(options: Options = {}) {
  const rate = options.rate === undefined ? {} : { rateCentsPerHour: options.rate };
  const nodes: BoardNode[] = [
    node("demand", { family: "demand", requestedUnits: 10 }),
    node("intake", { family: "process", activeSeconds: 60, resourceId: "clerk", ...rate }, 100),
    node(
      "split",
      {
        family: "decision",
        attribute: "receipt_match",
        standardWhen: "verified",
        missing: "hold",
        holdGate: "authorized_release",
        holdPlacement: "before_exception",
        standardCases: 8,
        exceptionCases: 2,
        ...(options.baselineSeconds === null ? {} : { baselineSeconds: options.baselineSeconds ?? 180 }),
      },
      200,
    ),
    node(
      "std",
      {
        family: "process",
        activeSeconds: 60,
        resourceId: "reviewer",
        gates: [{ id: "authorized_release", state: "unknown" }],
        ...rate,
      },
      300,
    ),
    node(
      "exc",
      {
        family: "process",
        activeSeconds: 360,
        resourceId: "reviewer",
        gates: [{ id: "authorized_release", state: "unknown" }],
        ...rate,
      },
      400,
    ),
    node("clerk", { family: "constraint", resourceId: "clerk", availableSeconds: 1200 }, 500),
    node(
      "reviewer",
      { family: "constraint", resourceId: "reviewer", availableSeconds: options.reviewerSeconds ?? 1140 },
      600,
    ),
    node(
      "score",
      {
        family: "economics",
        currency: options.currency ?? "CAD",
        fixedWeeklyCents: 0,
        variableCentsPerUnit: 0,
        variableBasis: "known",
      },
      700,
    ),
  ];
  const edges: BoardEdge[] = [
    edge("e1", "demand", "intake"),
    edge("e2", "intake", "split"),
    edge("e3", "split", "std", "standard_out"),
    edge("e4", "split", "exc", "exception_out"),
    edge("e5", "std", "score"),
    edge("e6", "exc", "score"),
    { id: "r1", source: "clerk", target: "intake", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" } as BoardEdge,
    { id: "r2", source: "reviewer", target: "std", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" } as BoardEdge,
    { id: "r3", source: "reviewer", target: "exc", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" } as BoardEdge,
  ];
  return { nodes, edges };
}

/**
 * The old route as a serial board: one three-minute reviewer step. R2-11: a serial
 * baseline is comparable only when its own route computes, so the fixture has one.
 */
function serialBoard(requestedUnits = 10, currency: "CAD" | "USD" = "CAD") {
  const nodes: BoardNode[] = [
    node("demand", { family: "demand", requestedUnits }),
    node("old", { family: "process", activeSeconds: 180, batchSize: 1, resourceId: "reviewer" }, 50),
    node("reviewer", { family: "constraint", resourceId: "reviewer", availableSeconds: 6000 }, 75),
    node("score", { family: "economics", currency, fixedWeeklyCents: 0 }, 100),
  ];
  const edges: BoardEdge[] = [
    edge("o1", "demand", "old"),
    edge("o2", "old", "score"),
    { id: "o3", source: "reviewer", target: "old", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" } as BoardEdge,
  ];
  return { nodes, edges };
}

function request(candidate: ReturnType<typeof routedBoard>, baseline = serialBoard()): ReplayRequest {
  return {
    baseline: toGraphPayload(baseline.nodes, baseline.edges),
    candidate: toGraphPayload(candidate.nodes, candidate.edges),
    baseline_name: "Baseline",
    candidate_name: "Split",
    engine_version: "routed-week/1",
  };
}

describe("version dispatch", () => {
  it("names the engine a board freezes under", () => {
    expect(engineForBoard(routedBoard().nodes)).toBe(ROUTED_ENGINE_VERSION);
    expect(engineForBoard(serialBoard().nodes)).toBe(SERIAL_ENGINE_VERSION);
    expect(ROUTED_ENGINE_VERSION).toBe("routed-week/1");
    expect(SERIAL_ENGINE_VERSION).toBe("serial-week/1");
  });

  it("replays a routed request with the routed evaluator", () => {
    const output = evaluateRun(request(routedBoard()));
    expect(output).toHaveProperty("ledgers");
    expect((output as { engine_version: string }).engine_version).toBe("routed-week/1");
  });

  it("keeps a request with no engine on the serial evaluator", () => {
    const { nodes, edges } = serialBoard();
    const graph = toGraphPayload(nodes, edges);
    const unnamed = evaluateRun({ baseline: graph, candidate: graph });
    const named = evaluateRun({ baseline: graph, candidate: graph, engine_version: "serial-week/1" });
    expect(unnamed).toEqual(named);
    expect(unnamed).not.toHaveProperty("ledgers");
    expect(unnamed).toHaveProperty("rows");
  });

  it("refuses an engine it does not replay, as a request problem", () => {
    const { nodes, edges } = serialBoard();
    const graph = toGraphPayload(nodes, edges);
    expect(() => evaluateRun({ baseline: graph, candidate: graph, engine_version: "serial-week/9" })).toThrow(
      ReplayRequestError,
    );
  });

  it("refuses a routed replay of a board with no split", () => {
    const { nodes, edges } = serialBoard();
    const graph = toGraphPayload(nodes, edges);
    expect(() => evaluateRun({ baseline: graph, candidate: graph, engine_version: "routed-week/1" })).toThrow(
      /split/,
    );
  });
});

describe("the routed run output", () => {
  it("reproduces the capacity-19 oracle and the ledger", () => {
    const { nodes, edges } = routedBoard();
    const output = evaluateRoutedRun({
      baseline: { name: "Baseline", ...serialBoard() },
      candidate: { name: "Split", nodes, edges },
    });
    expect(output.comparable).toBe(true);
    expect(output.ledgers.old_route?.completed).toBe(6);
    const reviewer = output.ledgers.old_route?.pools.find((pool) => pool.id === "reviewer");
    expect(reviewer?.usedSeconds).toBe(18 * 60);
    const ledger = output.ledgers.candidate!.ledger;
    expect([ledger.arrived, ledger.completed, ledger.held, ledger.deferred]).toEqual([10, 8, 2, 0]);
    expect(output.comparison?.basis).toBe("unknown");
    expect(output.comparison?.throughput_delta).toBe(2);
    expect(output.verdict).toBe("undetermined");
    expect(output.verdict_reason).toMatch(/eligibility/i);
    expect(output.rows.find((row) => row.label === "Released cases")).toEqual({
      label: "Released cases",
      left: "6",
      right: "8",
      delta: "+2",
    });
    // Stored data carries no per-case trace.
    expect(JSON.stringify(output)).not.toContain("\"trace\"");
  });

  it("changes when a ledger input changes", () => {
    const ample = evaluateRun(request(routedBoard({ reviewerSeconds: 6000 }))) as ReturnType<
      typeof evaluateRoutedRun
    >;
    const tight = evaluateRun(request(routedBoard())) as ReturnType<typeof evaluateRoutedRun>;
    expect(JSON.stringify(ample.ledgers)).not.toBe(JSON.stringify(tight.ledgers));
    expect(ample.ledgers.old_route?.completed).toBe(10);
    expect(tight.ledgers.old_route?.completed).toBe(6);
    // The control omits the two holds; a raw count difference cannot settle eligibility.
    expect(ample.comparison?.throughput_delta).toBe(-2);
    expect(ample.verdict).toBe("undetermined");
  });

  it("is deterministic and survives a JSON round trip unchanged", () => {
    const first = JSON.stringify(evaluateRun(request(routedBoard())));
    const second = JSON.stringify(evaluateRun(request(routedBoard())));
    expect(first).toBe(second);
    expect(JSON.stringify(JSON.parse(first))).toBe(first);
  });

  it("records eligibility, and refuses a headline when the sides disagree", () => {
    const same = evaluateRoutedRun({
      baseline: serialBoard(),
      candidate: routedBoard(),
    });
    expect(same.eligibility).toEqual({
      comparable: true,
      reasons: [],
      baseline_kind: "serial",
      candidate_kind: "routed",
    });

    const volume = evaluateRoutedRun({ baseline: serialBoard(12), candidate: routedBoard() });
    expect(volume.comparable).toBe(false);
    expect(volume.eligibility.comparable).toBe(false);
    expect(volume.reasons.join(" ")).toMatch(/volumes differ \(12 vs 10\)/);

    const money = evaluateRoutedRun({ baseline: serialBoard(10, "USD"), candidate: routedBoard() });
    expect(money.comparable).toBe(false);
    expect(money.reasons).toContain("The currencies differ.");
  });

  it("names a missing old-route time instead of inventing one", () => {
    const output = evaluateRoutedRun({
      baseline: serialBoard(),
      candidate: routedBoard({ baselineSeconds: null }),
    });
    expect(output.comparable).toBe(false);
    expect(output.comparison).toBeNull();
    expect(output.reasons.join(" ")).toMatch(/old-route time/);
    expect(output.verdict).toBe("undetermined");
  });

  it("carries the compiler's diagnostics for both sides", () => {
    const output = evaluateRoutedRun({ baseline: serialBoard(), candidate: routedBoard() });
    const codes = output.diagnostics.candidate.map((item) => item.code);
    // No labour rate is recorded on any step, so the cost is unknown, not zero.
    expect(codes).toContain("rate_missing");
    expect(output.diagnostics.baseline).toEqual([]);
    const known = evaluateRoutedRun({ baseline: serialBoard(), candidate: routedBoard({ rate: 3000 }) });
    expect(known.diagnostics.candidate.map((item) => item.code)).not.toContain("rate_missing");
    expect(JSON.stringify(known.diagnostics)).not.toBe(JSON.stringify(output.diagnostics));
  });

  it("evaluates a routed baseline too and keeps its ledger", () => {
    const output = evaluateRoutedRun({ baseline: routedBoard({ reviewerSeconds: 6000 }), candidate: routedBoard() });
    expect(output.eligibility.baseline_kind).toBe("routed");
    expect(output.ledgers.baseline?.ledger.completed).toBe(8);
    expect(output.ledgers.candidate?.ledger.completed).toBe(8);
  });
});

describe("the return visit of a routed run", () => {
  it("re-reads it with the routed evaluator, not the serial comparison", () => {
    const base = serialBoard();
    const child = routedBoard();
    const visit = returnVisitOf({
      trials: [
        { id: "t1", decision_run_id: "run_1", question: "q", prediction: "p" } as unknown as Trial,
      ],
      runs: [
        {
          id: "run_1",
          baseline_branch_id: "b",
          baseline_rev: 1,
          candidate_branch_id: "c",
          candidate_rev: 1,
          engine_version: "routed-week/1",
          // A routed case set is the class counts: it must not be read as a volume.
          case_set: [8, 2, 0],
          output: { verdict: "right" },
        } as unknown as DecisionRun,
      ],
      branches: {
        b: { id: "b", rev: 1, nodes: base.nodes, edges: base.edges, requestedUnits: 10 },
        c: { id: "c", rev: 1, nodes: child.nodes, edges: child.edges, requestedUnits: 10 },
      },
    });
    expect(visit.entries[0].currentVerdict).toBe("undetermined");
    expect(visit.entries[0].changed).toBe(true);
  });
});

/** Set one field on the first card of a family. */
function withField(board: { nodes: BoardNode[]; edges: BoardEdge[] }, family: string, data: Record<string, unknown>) {
  return {
    edges: board.edges,
    nodes: board.nodes.map((entry) =>
      entry.data.family === family ? ({ ...entry, data: { ...entry.data, ...data } } as BoardNode) : entry,
    ),
  };
}

describe("R1-1: a routed run is only as comparable as the serial one", () => {
  // Each term the serial `compareEligibility` reads, and where the board records it.
  const terms: Array<[string, string, Record<string, unknown>, RegExp]> = [
    ["perspective", "economics", { perspective: "payer" }, /payer perspectives differ/],
    ["buyer deadline", "demand", { buyerMaxDays: 5 }, /deadline differs/],
    ["cohort", "demand", { cohort: "Premium accounts" }, /cohorts differ/],
    ["unit of work", "demand", { unitOfWork: "invoice line" }, /units of work differ/],
    ["period", "demand", { period: "month" }, /observation periods differ/],
    ["committed load", "demand", { committedLoad: "40 per day" }, /committed load differs/],
    ["quality floor", "demand", { qualityFloor: "99% accurate" }, /quality or service floors differ/],
    ["outcome definition", "demand", { outcomeDefinition: "paid in full" }, /outcome definitions differ/],
  ];

  it("serves a clear verdict only when the contract terms agree", () => {
    const agreed = evaluateRoutedRun({ baseline: serialBoard(), candidate: capacityNineBoard() });
    expect(agreed.verdict).toBe("right");
    expect(agreed.rows.find((row) => row.label === "Released cases")?.delta).toBe("+3");
  });

  for (const [label, family, data, pattern] of terms) {
    it("refuses a verdict when the " + label + " differs", () => {
      const baseline = withField(serialBoard(), family, data);
      const output = evaluateRoutedRun({ baseline, candidate: routedBoard() });
      expect(output.comparable).toBe(false);
      expect(output.reasons.join(" ")).toMatch(pattern);
      expect(output.eligibility.comparable).toBe(false);
      expect(output.eligibility.reasons).toEqual(output.reasons);
      expect(output.verdict).toBe("undetermined");
      expect(output.verdict_reason).toMatch(/^No verdict: /);
      // The columns stay, the delta does not.
      expect(output.rows.length).toBeGreaterThan(0);
      expect(output.rows.every((row) => row.delta === null)).toBe(true);
      // Replaying the same boards gives the same answer.
      const replayed = evaluateRun(request(routedBoard(), baseline)) as ReturnType<typeof evaluateRoutedRun>;
      expect(replayed.verdict).toBe("undetermined");
      expect(JSON.stringify(replayed.eligibility)).toBe(JSON.stringify(output.eligibility));
    });
  }

  it("applies the same test on a candidate-side difference, and to a routed baseline", () => {
    const candidate = withField(routedBoard(), "demand", { cohort: "Premium accounts" });
    expect(evaluateRoutedRun({ baseline: serialBoard(), candidate }).verdict).toBe("undetermined");
    expect(evaluateRoutedRun({ baseline: routedBoard(), candidate }).verdict).toBe("undetermined");
    expect(
      evaluateRoutedRun({
        baseline: withField(routedBoard(), "economics", { perspective: "payer" }),
        candidate: routedBoard(),
      }).comparable,
    ).toBe(false);
  });

  it("refuses a verdict when the perspective differs", () => {
    const output = evaluateRoutedRun({
      baseline: withField(routedBoard(), "economics", { perspective: "payer" }),
      candidate: capacityNineBoard(),
    });
    expect(output.comparable).toBe(false);
    expect(output.verdict).toBe("undetermined");
    expect(output.reasons.join(" ")).toContain("payer perspectives differ");
  });

  it("reads the terms the way the serial test does (one definition)", () => {
    const baseline = withField(serialBoard(), "demand", { cohort: " Premium accounts ", period: "week" });
    const candidate = withField(routedBoard(), "demand", { cohort: "Premium accounts", period: "month" });
    const routed = evaluateRoutedRun({ baseline, candidate });
    const serial = compareEligibility(
      sideOf({ name: "baseline", ...baseline, requestedUnits: 10 }),
      sideOf({ name: "candidate", ...candidate, requestedUnits: 10 }),
    );
    // Padding is not a difference; the period is.
    expect(routed.reasons.filter((reason) => /cohorts/.test(reason))).toEqual([]);
    expect(routed.reasons.filter((reason) => /periods/.test(reason))).toEqual(
      serial.reasons.filter((reason) => /periods/.test(reason)),
    );
  });

  it("makes a return visit read an incomparable pair as undetermined", () => {
    const base = withField(serialBoard(), "demand", { qualityFloor: "99% accurate" });
    const child = routedBoard();
    const visit = returnVisitOf({
      trials: [{ id: "t1", decision_run_id: "run_1", question: "q", prediction: "p" } as unknown as Trial],
      runs: [
        {
          id: "run_1",
          baseline_branch_id: "b",
          baseline_rev: 1,
          candidate_branch_id: "c",
          candidate_rev: 1,
          engine_version: "routed-week/1",
          case_set: [8, 2, 0],
          output: { verdict: "right" },
        } as unknown as DecisionRun,
      ],
      branches: {
        b: { id: "b", rev: 1, nodes: base.nodes, edges: base.edges, requestedUnits: 10 },
        c: { id: "c", rev: 1, nodes: child.nodes, edges: child.edges, requestedUnits: 10 },
      },
    });
    expect(visit.entries[0].currentVerdict).toBe("undetermined");
    expect(visit.entries[0].changed).toBe(true);
  });
});

describe("R1-2: a step above the engine's range is a named result, not a throw", () => {
  function slow(seconds: number) {
    const board = routedBoard();
    return {
      edges: board.edges,
      nodes: board.nodes.map((entry) =>
        entry.id === "exc" ? ({ ...entry, data: { ...entry.data, activeSeconds: seconds } } as BoardNode) : entry,
      ),
    };
  }

  it("names the step in the compiler", () => {
    const plan = projectRouted(slow(1_000_000).nodes, slow(1_000_000).edges);
    expect(plan.spec).toBeNull();
    expect(plan.diagnostics.map((item) => item.code)).toContain("time_out_of_range");
    const fractional = projectRouted(slow(90.5).nodes, slow(90.5).edges);
    expect(fractional.diagnostics.map((item) => item.code)).toContain("time_out_of_range");
    // The boundary itself is fine.
    expect(projectRouted(slow(86_400).nodes, slow(86_400).edges).spec).not.toBeNull();
  });

  it("names what the engine rejects that the compiler did not check itself", () => {
    // 2e9 seconds of capacity is above the engine's range; `graph.py` does not stop it.
    const board = routedBoard();
    const nodes = board.nodes.map((entry) =>
      entry.id === "reviewer"
        ? ({ ...entry, data: { ...entry.data, availableSeconds: 2_000_000_000 } } as BoardNode)
        : entry,
    );
    const plan = projectRouted(nodes, board.edges);
    expect(plan.spec).toBeNull();
    expect(plan.diagnostics.map((item) => item.code)).toContain("engine_rejected");
    const output = evaluateRoutedRun({ baseline: serialBoard(), candidate: { nodes, edges: board.edges } });
    expect(output.verdict).toBe("undetermined");
    expect(output.reasons.join(" ")).toMatch(/routed engine cannot take this board/);
  });

  it("evaluates to an undetermined output instead of throwing", () => {
    const board = slow(1_000_000);
    const output = evaluateRoutedRun({ baseline: serialBoard(), candidate: board });
    expect(output.comparable).toBe(false);
    expect(output.verdict).toBe("undetermined");
    expect(output.reasons.join(" ")).toMatch(/86400/);
    expect(output.ledgers.candidate).toBeNull();
    expect(output.diagnostics.candidate.map((item) => item.code)).toContain("time_out_of_range");
  });

  it("replays the same result, so a frozen run of it verifies", () => {
    const board = slow(1_000_000);
    const replay = request(board);
    const first = JSON.stringify(evaluateRun(replay));
    expect(JSON.stringify(evaluateRun(replay))).toBe(first);
    expect(JSON.parse(first).verdict).toBe("undetermined");
  });

  it("says so when the old-route time is out of range", () => {
    const output = evaluateRoutedRun({
      baseline: serialBoard(),
      candidate: routedBoard({ baselineSeconds: 200_000 }),
    });
    expect(output.verdict).toBe("undetermined");
    expect(output.reasons.join(" ")).toMatch(/old-route time per case \(200000 seconds\)/);
  });

  it("reports an unreadable snapshot as a request problem (422), not a crash (503)", () => {
    expect(() =>
      evaluateRun({
        baseline: { nodes: null, edges: [] } as never,
        candidate: toGraphPayload(routedBoard().nodes, routedBoard().edges),
        engine_version: "routed-week/1",
      }),
    ).toThrow(ReplayRequestError);
  });
});

describe("R1-16: an uncomputable routed board still names its class counts", () => {
  it("reads the counts from the split whether or not the board compiles", () => {
    const board = routedBoard();
    expect(routedCaseCounts(board.nodes)).toEqual([8, 2, 0]);
    // Uncomputable (a step above the engine's range), yet the counts are the case set.
    const slow = board.nodes.map((entry) =>
      entry.id === "exc" ? ({ ...entry, data: { ...entry.data, activeSeconds: 1_000_000 } } as BoardNode) : entry,
    );
    expect(projectRouted(slow, board.edges).spec).toBeNull();
    expect(routedCaseCounts(slow)).toEqual([8, 2, 0]);
    // A missing-classification count is the third class.
    const missing = board.nodes.map((entry) =>
      entry.id === "split" ? ({ ...entry, data: { ...entry.data, missingCases: 3 } } as BoardNode) : entry,
    );
    expect(routedCaseCounts(missing)).toEqual([8, 2, 3]);
  });

  it("is null when the split carries no whole counts, and for a board with no split", () => {
    const board = routedBoard();
    const fractional = board.nodes.map((entry) =>
      entry.id === "split" ? ({ ...entry, data: { ...entry.data, standardCases: 7.5 } } as BoardNode) : entry,
    );
    expect(routedCaseCounts(fractional)).toBeNull();
    const absent = board.nodes.map((entry) =>
      entry.id === "split" ? ({ ...entry, data: { ...entry.data, exceptionCases: undefined } } as BoardNode) : entry,
    );
    expect(routedCaseCounts(absent)).toBeNull();
    expect(routedCaseCounts(serialBoard().nodes)).toBeNull();
  });
});

// --- R2-3: the routed verdict speaks the dominance vocabulary ------------------------


/** The handbook's capacity scenario with no authority gate: eight standard, one exception. */
function capacityNineBoard() {
  const board = routedBoard();
  return {
    edges: board.edges,
    nodes: board.nodes.map((entry) => {
      if (entry.id === "split") {
        return { ...entry, data: { ...entry.data, missing: "exception", holdGate: undefined, holdPlacement: undefined } } as BoardNode;
      }
      if (entry.id === "std" || entry.id === "exc") {
        return { ...entry, data: { ...entry.data, gates: [] } } as BoardNode;
      }
      return entry;
    }),
  };
}

describe("R2-3: the handbook's worked numbers keep their verdict", () => {
  it("6 complete in 18 reviewer minutes against 9 in 14 at capacity 19 is the routed week ahead", () => {
    const output = evaluateRoutedRun({ baseline: serialBoard(), candidate: capacityNineBoard() });
    expect(output.comparable).toBe(true);
    expect(output.ledgers.old_route?.completed).toBe(6);
    const old = output.ledgers.old_route?.pools.find((pool) => pool.id === "reviewer");
    expect(old?.usedSeconds).toBe(18 * 60);
    expect(output.ledgers.candidate?.ledger.completed).toBe(9);
    const reviewer = output.ledgers.candidate?.ledger.pools.find((pool) => pool.id === "reviewer");
    expect(reviewer?.usedSeconds).toBe(14 * 60);
    expect(output.comparison?.basis).toBe("throughput");
    expect(output.verdict).toBe("right");
    expect(output.verdict_reason).toContain("ahead at 0–6, behind at 7–10");
  });
});

describe("R2-3: trade-off and undetermined, as the serial dominance says them", () => {
  const ledger = (over: Record<string, unknown>) =>
    ({
      completed: 10,
      completedKnown: true,
      contributionKnown: false,
      contributionCents: null,
      pools: [{ id: "reviewer", usedSeconds: 1800 }],
      ...over,
    }) as never;
  const comparison = (basis: "minutes_at_same_completions" | "throughput" | "unknown") =>
    ({ basis, reversal: "REVERSAL." }) as never;

  it("is a winner only when nothing is worse", () => {
    const better = routedDominance({
      comparison: comparison("minutes_at_same_completions"),
      old: ledger({}),
      now: ledger({ pools: [{ id: "reviewer", usedSeconds: 1200 }] }),
    });
    expect(better.verdict).toBe("right");
    const worse = routedDominance({
      comparison: comparison("minutes_at_same_completions"),
      old: ledger({}),
      now: ledger({ pools: [{ id: "reviewer", usedSeconds: 2400 }] }),
    });
    expect(worse.verdict).toBe("left");
    const same = routedDominance({
      comparison: comparison("minutes_at_same_completions"),
      old: ledger({}),
      now: ledger({}),
    });
    expect(same).toEqual({ verdict: "tie", reason: "REVERSAL." });
  });

  it("says so when a tie hides cases that moved between rejected, held and deferred (R3-8)", () => {
    const shifted = routedDominance({
      comparison: comparison("minutes_at_same_completions"),
      old: ledger({ rejected: 3, held: 0, deferred: 0, capacityUnknown: 0 }),
      now: ledger({ rejected: 0, held: 3, deferred: 0, capacityUnknown: 0 }),
    });
    expect(shifted.verdict).toBe("tie");
    expect(shifted.reason).toContain("cases moved between outcomes: rejected 3 to 0, held 0 to 3");
    expect(shifted.reason.endsWith("REVERSAL.")).toBe(true);
    const level = routedDominance({
      comparison: comparison("minutes_at_same_completions"),
      old: ledger({ rejected: 3, held: 1 }),
      now: ledger({ rejected: 3, held: 1 }),
    });
    expect(level).toEqual({ verdict: "tie", reason: "REVERSAL." });
    expect(caseShiftSentence({ deferred: 2 }, { deferred: 5 })).toMatch(/deferred 2 to 5/);
    expect(caseShiftSentence({}, {})).toBeNull();
  });

  it("names as level only the measures that were actually compared (R4-4)", () => {
    const moved = { old: ledger({ rejected: 3 }), now: ledger({ held: 3 }) };
    // Minutes are compared only at the same completions: with the throughput basis
    // the sentence must not claim minutes were level.
    const throughputBasis = routedDominance({ comparison: comparison("throughput"), ...moved });
    expect(throughputBasis.verdict).toBe("tie");
    expect(throughputBasis.reason).toContain("Level on released cases, but cases moved");
    expect(throughputBasis.reason).not.toMatch(/minutes|contribution/);
    // Same completions, no contribution stated: minutes yes, contribution no.
    const noMoney = routedDominance({ comparison: comparison("minutes_at_same_completions"), ...moved });
    expect(noMoney.reason).toContain("Level on released cases and reviewer minutes, but cases moved");
    expect(noMoney.reason).not.toContain("contribution");
    // Both sides state a contribution and it is equal: it is named.
    const money = {
      old: ledger({ rejected: 3, contributionKnown: true, contributionCents: "9000" }),
      now: ledger({ held: 3, contributionKnown: true, contributionCents: "9000" }),
    };
    const withMoney = routedDominance({ comparison: comparison("minutes_at_same_completions"), ...money });
    expect(withMoney.reason).toContain(
      "Level on released cases, reviewer minutes and weekly contribution, but cases moved",
    );
    expect(caseShiftSentence({ held: 1 }, { held: 2 }, ["released cases", "a minutes", "b minutes"])).toContain(
      "Level on released cases, a minutes and b minutes, but",
    );
  });

  it("is a trade-off when contribution disagrees with the minutes", () => {
    const result = routedDominance({
      comparison: comparison("minutes_at_same_completions"),
      old: ledger({ contributionKnown: true, contributionCents: "9000" }),
      now: ledger({
        contributionKnown: true,
        contributionCents: "8000",
        pools: [{ id: "reviewer", usedSeconds: 1200 }],
      }),
    });
    expect(result.verdict).toBe("tradeoff");
    expect(result.reason).toContain("better on reviewer minutes and worse on weekly contribution");
    expect(result.reason).toContain("REVERSAL.");
  });

  it("is a trade-off when another pool takes more minutes than the old route used", () => {
    const result = routedDominance({
      comparison: comparison("minutes_at_same_completions"),
      old: ledger({}),
      now: ledger({
        pools: [
          { id: "reviewer", usedSeconds: 600 },
          { id: "specialist", usedSeconds: 720 },
        ],
      }),
    });
    expect(result.verdict).toBe("tradeoff");
    expect(result.reason).toContain("worse on specialist minutes");
  });

  it("compares contribution exactly, above 2^53, and when completions differ", () => {
    const result = routedDominance({
      comparison: comparison("throughput"),
      old: ledger({ completed: 6, contributionKnown: true, contributionCents: "9007199254740993" }),
      now: ledger({ completed: 9, contributionKnown: true, contributionCents: "9007199254740992" }),
    });
    // More cases, one cent less money: no winner.
    expect(result.verdict).toBe("tradeoff");
    expect(result.reason).toContain("better on released cases and worse on weekly contribution");
    // Other pools are not compared when the completions differ (M3.4 basis rule).
    const quiet = routedDominance({
      comparison: comparison("throughput"),
      old: ledger({ completed: 6 }),
      now: ledger({ completed: 9, pools: [{ id: "reviewer", usedSeconds: 9999 }] }),
    });
    expect(quiet.verdict).toBe("right");
  });

  it("is undetermined when one contribution is known and the other is not", () => {
    const result = routedDominance({
      comparison: comparison("minutes_at_same_completions"),
      old: ledger({ contributionKnown: true, contributionCents: "9000" }),
      now: ledger({ pools: [{ id: "reviewer", usedSeconds: 1200 }] }),
    });
    expect(result.verdict).toBe("undetermined");
    expect(result.reason).toContain("weekly contribution is unknown");
    // Neither side states one: money is not a measure at all.
    const neither = routedDominance({
      comparison: comparison("minutes_at_same_completions"),
      old: ledger({}),
      now: ledger({ pools: [{ id: "reviewer", usedSeconds: 1200 }] }),
    });
    expect(neither.verdict).toBe("right");
  });

  it("keeps the capacity-unknown sentence for an unrecorded pool capacity", () => {
    const result = routedDominance({
      comparison: comparison("unknown"),
      old: ledger({}),
      now: ledger({ completedKnown: false }),
    });
    expect(result).toEqual({ verdict: "undetermined", reason: "REVERSAL." });
  });

  it("reaches the run output through a real board with a second pool", () => {
    const board = routedBoard({ reviewerSeconds: 6000 });
    const nodes: BoardNode[] = [
      ...board.nodes.map((entry) =>
        entry.id === "exc"
          ? ({ ...entry, data: { ...entry.data, resourceId: "specialist", gates: [] } } as BoardNode)
          : entry.id === "std" || entry.id === "split"
            ? ({
                ...entry,
                data: { ...entry.data, ...(entry.id === "std" ? { gates: [] } : { missing: "exception", holdGate: undefined, holdPlacement: undefined }) },
              } as BoardNode)
            : entry,
      ),
      node("specialist", { family: "constraint", resourceId: "specialist", availableSeconds: 6000 }, 800),
    ];
    const edges: BoardEdge[] = [
      ...board.edges.filter((entry) => entry.id !== "r3"),
      { id: "r4", source: "specialist", target: "exc", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" } as BoardEdge,
    ];
    const output = evaluateRoutedRun({ baseline: serialBoard(), candidate: { nodes, edges } });
    expect(output.comparable).toBe(true);
    expect(output.comparison?.basis).toBe("minutes_at_same_completions");
    // Reviewer minutes fall (8 against 30) while a pool the old route never used
    // now carries the exceptions: better on one, worse on another.
    expect(output.verdict).toBe("tradeoff");
    expect(output.verdict_reason).toContain("worse on specialist minutes");
  });
});

describe("R2-11: each side answers for its own volume and its own route", () => {
  it("a baseline with no demand card does not borrow the candidate's volume", () => {
    const base = serialBoard();
    const noDemand = { nodes: base.nodes.filter((entry) => entry.data.family !== "demand"), edges: [] as BoardEdge[] };
    const output = evaluateRoutedRun({ baseline: noDemand, candidate: routedBoard() });
    expect(output.comparable).toBe(false);
    expect(output.reasons.join(" ")).toMatch(/volumes differ \(0 vs 10\)/);
    expect(output.verdict).toBe("undetermined");
  });

  it("a serial baseline whose own route does not compute is not comparable", () => {
    const base = serialBoard();
    // A step with no time recorded: the serial projection has no result.
    const broken = {
      nodes: base.nodes.map((entry) =>
        entry.id === "old" ? ({ ...entry, data: { ...entry.data, batchSize: 0 } } as BoardNode) : entry,
      ),
      edges: base.edges,
    };
    const output = evaluateRoutedRun({ baseline: { name: "Old shop", ...broken }, candidate: routedBoard() });
    expect(output.comparable).toBe(false);
    expect(output.reasons).toContain("Old shop has no computable route.");
    expect(output.verdict).toBe("undetermined");
  });
});

describe("R5-9: the old route's pinned time is stated and checked against the baseline", () => {
  it("records the pin and the baseline's own step time, with no warning when they agree", () => {
    const output = evaluateRoutedRun({
      baseline: { name: "Baseline", ...serialBoard() },
      candidate: { name: "Split", ...routedBoard() },
    });
    expect(output.comparison?.old_route_seconds).toBe(180);
    expect(output.comparison?.baseline_step_seconds).toBe(180);
    expect(output.comparison?.pinned_note).toBe(
      "The old route is pinned at 180 seconds per case on reviewer, the time recorded on the split; " +
        "it is not re-read from the baseline board.",
    );
    expect(output.comparison?.pinned_note).not.toContain("Warning");
  });

  it("warns, in the record itself, when the baseline snapshot's step time differs", () => {
    const baseline = serialBoard();
    baseline.nodes.find((entry) => entry.id === "old")!.data.activeSeconds = 240;
    const output = evaluateRoutedRun({
      baseline: { name: "Baseline", ...baseline },
      candidate: { name: "Split", ...routedBoard() },
    });
    expect(output.comparison?.old_route_seconds).toBe(180);
    expect(output.comparison?.baseline_step_seconds).toBe(240);
    expect(output.comparison?.pinned_note).toContain(
      "Warning: the baseline snapshot's own step on reviewer takes 240 seconds per case, not 180; the comparison uses 180.",
    );
    // The numbers are unchanged by the warning: it is a statement, not a recompute.
    expect(output.ledgers.old_route?.completed).toBe(6);
    // The replay entry carries the same record.
    const replayed = evaluateRun(request(routedBoard(), baseline)) as typeof output;
    expect(replayed.comparison?.pinned_note).toBe(output.comparison?.pinned_note);
  });

  it("sums the baseline's steps on the compared pool and ignores a routed baseline", () => {
    expect(baselineStepSeconds(serialBoard().nodes, "reviewer")).toBe(180);
    expect(baselineStepSeconds(serialBoard().nodes, "clerk")).toBeNull();
    expect(baselineStepSeconds(routedBoard().nodes, "reviewer")).toBeNull();
    expect(pinnedNoteOf(180, null, "reviewer")).not.toContain("Warning");
  });
});
