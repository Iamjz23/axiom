import { describe, expect, it } from "vitest";
import { evaluateRun, evaluateSerialRun, type ReplayOutput } from "../../src/replay/entry";
import { comparisonSweep, sweepRecord } from "../../src/domain/sweep";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { toGraphPayload } from "../../src/domain/snapshot";
import type { BoardNode } from "../../src/domain/types";

/**
 * R2-1: the sweep a serial run shows under "verified" is computed by the replay
 * entry from the two stored snapshots, by the same function the panel calls.
 */
function boards() {
  const faster = seedNodes.map((node) =>
    node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: 360 } } : node,
  ) as BoardNode[];
  return {
    baseline: toGraphPayload(seedNodes, seedEdges),
    candidate: toGraphPayload(faster, seedEdges),
    faster,
  };
}

describe("the replay entry computes the sweep", () => {
  it("returns the same record the panel records, from the snapshots alone", () => {
    const { baseline, candidate, faster } = boards();
    const output = evaluateRun({
      baseline,
      candidate,
      baseline_name: "Baseline",
      candidate_name: "Faster",
    }) as ReplayOutput;
    expect(output.sweep).toBeTruthy();
    const expected = sweepRecord(
      comparisonSweep(
        { name: "Baseline", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 },
        { name: "Faster", nodes: faster, edges: seedEdges, requestedUnits: 6 },
        6,
      ),
    );
    expect(output.sweep).toEqual(expected);
    expect(output.sweep.summary.length).toBeGreaterThan(0);
    expect(output.sweep.from).toBe(0);
    expect(output.sweep.to).toBe(16);
    // And it moves when the stored inputs move.
    const slower = toGraphPayload(
      seedNodes.map((node) =>
        node.id === "print" ? ({ ...node, data: { ...node.data, activeSeconds: 3600 } } as BoardNode) : node,
      ),
      seedEdges,
    );
    const other = evaluateSerialRun({ baseline, candidate: slower, baseline_name: "Baseline", candidate_name: "Faster" });
    expect(JSON.stringify(other.sweep)).not.toBe(JSON.stringify(output.sweep));
    // Same snapshots, same sweep: a replay is repeatable.
    expect(JSON.stringify(evaluateSerialRun({ baseline, candidate, baseline_name: "Baseline", candidate_name: "Faster" }).sweep)).toBe(
      JSON.stringify(output.sweep),
    );
  });
});
