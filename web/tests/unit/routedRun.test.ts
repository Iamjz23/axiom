import { describe, expect, it } from "vitest";
import type { DecisionRun, Trial } from "../../src/api/client";
import { returnVisitOf } from "../../src/domain/returnVisit";
import { ReplayRequestError, evaluateRun, type ReplayRequest } from "../../src/replay/entry";
import {
  ROUTED_ENGINE_VERSION,
  SERIAL_ENGINE_VERSION,
  engineForBoard,
  evaluateRoutedRun,
} from "../../src/domain/routedRun";
import { toGraphPayload } from "../../src/domain/snapshot";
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

function serialBoard(requestedUnits = 10, currency: "CAD" | "USD" = "CAD") {
  const nodes: BoardNode[] = [
    node("demand", { family: "demand", requestedUnits }),
    node("score", { family: "economics", currency, fixedWeeklyCents: 0 }, 100),
  ];
  return { nodes, edges: [] as BoardEdge[] };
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
    expect(output.comparison?.basis).toBe("throughput");
    expect(output.comparison?.throughput_delta).toBe(2);
    expect(output.verdict).toBe("right");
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
    // The two held cases make the routed week complete fewer: behind, on throughput.
    expect(ample.comparison?.throughput_delta).toBe(-2);
    expect(ample.verdict).toBe("left");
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
    expect(visit.entries[0].currentVerdict).toBe("right");
    expect(visit.entries[0].changed).toBe(false);
  });
});
