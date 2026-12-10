import { describe, expect, it } from "vitest";
import {
  decisionReading,
  layerContract,
  moneyChain,
  routedArmCounts,
} from "../../src/domain/layers";
import type { RoutedSummary } from "../../src/domain/routedSummary";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardEdge, BoardNode } from "../../src/domain/types";

const summary: RoutedSummary = {
  standard: 8,
  exception: 2,
  requestedStatus: "blocked",
  completed: 8,
  held: 2,
  rejected: 0,
  deferred: 0,
  capacityUnknown: 0,
  completedKnown: true,
  contributionText: "unknown",
  note: "review asks 20 of 19 minutes; 8 released, 2 held.",
  bottleneck: "reviewer (blocked)",
  driver: "8 standard + 2 exception, blocked",
  pools: [],
};

function splitGraph() {
  const nodes: BoardNode[] = [
    { id: "d", type: "card", position: { x: 0, y: 0 }, data: { family: "demand", title: "Demand", requestedUnits: 10, actor: "AP clerk" } },
    {
      id: "split",
      type: "card",
      position: { x: 0, y: 0 },
      data: { family: "decision", title: "Route", standardCases: 8, exceptionCases: 2 },
    },
    {
      id: "std",
      type: "card",
      position: { x: 0, y: 0 },
      data: { family: "process", title: "Standard", actor: "AP reviewer", gates: [{ id: "release", state: "unknown" }] },
    },
    { id: "exc", type: "card", position: { x: 0, y: 0 }, data: { family: "process", title: "Exception", actor: "AP lead", gates: [{ id: "release", state: "unknown" }] } },
    {
      id: "evidence",
      type: "card",
      position: { x: 0, y: 0 },
      data: {
        family: "evidence",
        title: "Release policy",
        quote: "A release needs authority.",
        subject: "release condition",
        direction: "requires matched receipt and authority",
        review: "assumed",
      },
    },
    {
      id: "score",
      type: "card",
      position: { x: 0, y: 0 },
      data: {
        family: "economics",
        title: "Released",
        exceptionRegister: [
          { id: "a", caseKey: "EXC-1", duplicateCandidate: false, receiptReference: "R1", amountMinor: 1, currency: "CAD", path: "standard", verifier: "AP clerk", decidedAt: "2026-12-05", outcome: "released", note: "" },
          { id: "b", caseKey: "EXC-2", duplicateCandidate: true, receiptReference: "R1", amountMinor: 1, currency: "CAD", path: "exception", verifier: "AP lead", decidedAt: "2026-12-04", outcome: "held", note: "" },
        ],
      },
    },
  ];
  const edges: BoardEdge[] = [
    { id: "d-s", source: "d", target: "split", sourceHandle: "volume_out", targetHandle: "volume_in", relation: "flows_to" },
    { id: "std-arm", source: "split", target: "std", sourceHandle: "standard_out", targetHandle: "volume_in", relation: "flows_to" },
    { id: "exc-arm", source: "split", target: "exc", sourceHandle: "exception_out", targetHandle: "volume_in", relation: "flows_to" },
    { id: "ev", source: "evidence", target: "std", sourceHandle: "evidence_out", targetHandle: "evidence_in", relation: "attaches_evidence" },
    { id: "ev-exc", source: "evidence", target: "exc", sourceHandle: "evidence_out", targetHandle: "evidence_in", relation: "attaches_evidence" },
  ];
  return { nodes, edges };
}

describe("W5b routed arm counts", () => {
  it("puts the routed mix on the split's two outgoing wires", () => {
    const { nodes, edges } = splitGraph();
    const counts = routedArmCounts(nodes, edges, summary);
    expect(counts).toEqual([
      { edgeId: "std-arm", arm: "standard", count: 8, splitId: "split" },
      { edgeId: "exc-arm", arm: "exception", count: 2, splitId: "split" },
    ]);
  });

  it("falls back to the recorded split counts when no routed result exists", () => {
    const { nodes, edges } = splitGraph();
    expect(routedArmCounts(nodes, edges, null).map((count) => count.count)).toEqual([8, 2]);
  });
});

describe("W5b decision reading", () => {
  it("names authority, observed decision and missing approval on the exception arm", () => {
    const { nodes, edges } = splitGraph();
    const reading = decisionReading(edges[2], nodes, edges);
    expect(reading.authority).toContain("Release policy");
    expect(reading.observed).toBe("2026-12-04 (register)");
    expect(reading.missing).toContain("release");
    expect(reading.missing).toContain("unknown");
    // The Decision layer names the fact that would reverse it (handbook 6:481).
    expect(reading.reversal).toContain("Decide release");
    expect(reading.line).toContain("reverse:");
  });

  it("reads the standard arm's register date without adding a time", () => {
    const { nodes, edges } = splitGraph();
    expect(decisionReading(edges[1], nodes, edges).observed).toBe("2026-12-05 (register)");
  });

  it("does not name an unrelated branch claim as the authority", () => {
    const { nodes, edges } = splitGraph();
    const unrelated: BoardNode = {
      id: "unrelated",
      type: "card",
      position: { x: 0, y: 0 },
      data: {
        family: "evidence",
        title: "Sprint notes",
        quote: "The team agreed on a two-week sprint.",
        subject: "delivery cadence",
        direction: "requires confirmation before promising",
        review: "assumed",
      },
    };
    // The wire has no attached evidence; the branch's other claims are not it.
    const reading = decisionReading(edges[0], [...nodes, unrelated], edges);
    expect(reading.authority).toBe("No authority source is recorded.");
    expect(reading.missing).toBe("No missing approval is recorded.");
    expect(reading.line).not.toContain("Sprint notes");
    expect(reading.line).not.toContain("Release policy");

    // An unrelated claim attached to an endpoint is still not authority.
    const attached: BoardEdge = {
      id: "unrelated-attached",
      source: "unrelated",
      target: "d",
      sourceHandle: "evidence_out",
      targetHandle: "evidence_in",
      relation: "attaches_evidence",
    };
    const attachedReading = decisionReading(edges[0], [...nodes, unrelated], [...edges, attached]);
    expect(attachedReading.authority).toBe("No authority source is recorded.");
    expect(attachedReading.missing).toBe("No missing approval is recorded.");
  });
});

describe("W5b work layer", () => {
  it("names unit, artifacts, pool, denominator and the ordinary/held cases", () => {
    const edge = seedEdges.find((candidate) => candidate.id === "flow-demand-print")!;
    const text = layerContract("work", edge, seedNodes, seedEdges, { summary });
    expect(text).toContain("unit order");
    expect(text).toContain("Approved artwork");
    expect(text).toContain("Operator time");
    expect(text).toContain("8 released, 2 held");
    expect(text).toContain("ordinary case not named");
    expect(text).toContain("held case not named");
    // A process whose resourceId is absent still resolves its declared resource
    // wire; an unrelated constraint is not its pool.
    const loose = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, resourceId: undefined } } : node,
    );
    expect(layerContract("work", edge, loose, seedEdges, { summary })).toContain(
      "Operator time",
    );
    // An id-only capacity card (no resourceId) is still the projector's pool.
    const idOnly = seedNodes.map((node) =>
      node.id === "operator-pool"
        ? { ...node, data: { ...node.data, resourceId: undefined } }
        : node,
    );
    expect(layerContract("work", edge, idOnly, seedEdges, { summary })).toContain(
      "Operator time",
    );
    // Without a routed summary the layer must not present register rows as the
    // eligible-population denominator.
    expect(layerContract("work", edge, seedNodes, seedEdges, {})).toContain(
      "not measured on this board",
    );
    // Two resource wires: the projector takes the last constraint wire, and the
    // layer must read the same one rather than the first drawn edge.
    const secondPool: BoardNode = {
      id: "second-pool",
      type: "card",
      position: { x: 0, y: 0 },
      data: {
        family: "constraint",
        title: "Backup pool",
        resourceId: "backup",
        availableSeconds: 600,
      },
    };
    const twoWires = [
      ...seedEdges,
      {
        id: "resource-backup",
        source: "second-pool",
        target: "print",
        sourceHandle: "resource_out",
        targetHandle: "resource_in",
        relation: "uses_resource",
      } as BoardEdge,
    ];
    const textWithBackup = layerContract(
      "work",
      edge,
      [...seedNodes, secondPool],
      twoWires,
      { summary },
    );
    expect(textWithBackup).toContain("Backup pool");
    expect(textWithBackup).not.toContain("Operator time (");
  });
});

describe("W5b money chain", () => {
  it("keeps projected contribution and observed cash in separate fields", () => {
    const nodes = seedNodes.map((node) =>
      node.id === "score" ? { ...node, data: { ...node.data, actualCashCents: 5000 } } : node,
    );
    const chain = moneyChain(nodes, null, null);
    expect(chain.payer).toBe("Retail buyer");
    expect(chain.observedCash).toBe("CAD 50");
    expect(chain.projected).toBe("unknown");
    expect(chain.receipt).toContain("received");
  });

  it("says not recorded rather than zero when nothing was received", () => {
    const chain = moneyChain(seedNodes, null, null);
    expect(chain.observedCash).toBe("not recorded");
    expect(chain.projected).toBe("unknown");
  });
});

describe("W5b layer contract", () => {
  it("states the annotation first, whichever layer is active", () => {
    const edge: BoardEdge = {
      id: "ctx",
      source: "demand",
      target: "print",
      sourceHandle: "context_out",
      targetHandle: "context_in",
      relation: "context",
      contextLabel: "material",
    };
    expect(
      layerContract("money", edge, seedNodes, [...seedEdges, edge], {}),
    ).toContain("Annotation: material");
  });
});
