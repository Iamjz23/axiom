import { describe, expect, it } from "vitest";
import { describeEdge } from "../../src/domain/edgeDetail";
import type { BoardEdge, BoardNode, CardData, Family } from "../../src/domain/types";

/**
 * Hand-built oracles for the wire inspector (W4a.5), computed from the fixture
 * graph below before running the code: one demand, one split, two process
 * arms, a pool, one evidence card and one action chip.
 */
function node(id: string, family: Family, title: string, extra: Partial<CardData> = {}): BoardNode {
  return { id, type: "card", position: { x: 0, y: 0 }, data: { family, title, ...extra } } as BoardNode;
}
function edge(
  id: string,
  source: string,
  target: string,
  relation: BoardEdge["relation"],
  extra: Partial<BoardEdge> = {},
): BoardEdge {
  return { id, source, target, relation, ...extra } as BoardEdge;
}

const nodes: BoardNode[] = [
  node("d", "demand", "Orders"),
  node("s", "decision", "Route"),
  node("p", "process", "Print labels"),
  node("x", "process", "Review exception"),
  node("pool", "constraint", "Reviewer time"),
  node("ev", "evidence", "Proof read", { quote: " signed proof ", review: "supported", sourceTitle: " Shop log " }),
  node("act", "action", "Chase"),
];
const edges: BoardEdge[] = [
  edge("e-vol", "d", "s", "flows_to"),
  edge("e-std", "s", "p", "flows_to", { sourceHandle: "standard_out" }),
  edge("e-exc", "s", "x", "flows_to", { sourceHandle: "exception_out" }),
  edge("e-stale-handle", "p", "x", "flows_to", { sourceHandle: "standard_out" }),
  edge("e-min", "p", "pool", "uses_resource"),
  edge("e-claim", "ev", "p", "attaches_evidence"),
  edge("e-claim2", "ev", "d", "attaches_evidence"),
  edge("e-claim3", "ev", "s", "attaches_evidence"),
  edge("e-ctx", "d", "p", "context", { contextLabel: "money" }),
  edge("e-ctx2", "p", "pool", "context"),
  edge("e-act", "act", "p", "targets"),
  edge("e-ghost", "d", "ghost", "flows_to"),
  edge("e-badclaim", "act", "p", "attaches_evidence"),
];

describe("describeEdge", () => {
  it("volume wire: carries volume, ends named, evidence from either end deduped", () => {
    const detail = describeEdge("e-vol", nodes, edges);
    expect(detail).not.toBeNull();
    expect(detail).toMatchObject({
      relation: "flows_to",
      relationLabel: "Volume",
      carriesVolume: true,
      annotation: false,
      arm: null,
      source: { id: "d", title: "Orders", family: "demand" },
      target: { id: "s", title: "Route", family: "decision" },
    });
    // Rule: evidence is collected from either end and deduplicated by id. The
    // ends of e-vol are d and s; ev attaches to BOTH (e-claim2 to d, e-claim3 to
    // s), so a missing dedupe would return [ev, ev].
    expect(detail?.evidence.map((item) => item.id)).toEqual(["ev"]);
    expect(detail?.evidence).toHaveLength(1);
    expect(detail?.evidence[0]).toMatchObject({ quote: "signed proof", review: "supported", sourceTitle: "Shop log" });
    expect(detail?.summary).toBe("Orders → Route (volume)");
  });

  it("split arms: standard and exception contracts name their arm", () => {
    expect(describeEdge("e-std", nodes, edges)).toMatchObject({ arm: "standard" });
    expect(describeEdge("e-std", nodes, edges)?.contract).toContain("standard arm of the split");
    expect(describeEdge("e-exc", nodes, edges)).toMatchObject({ arm: "exception" });
    expect(describeEdge("e-exc", nodes, edges)?.contract).toContain("exception arm of the split");
  });

  it("a stale standard_out handle on a non-split card is not an arm", () => {
    const detail = describeEdge("e-stale-handle", nodes, edges);
    expect(detail?.arm).toBeNull();
    expect(detail?.contract).not.toContain("arm of the split");
  });

  it("minutes wire carries minutes, never volume", () => {
    expect(describeEdge("e-min", nodes, edges)).toMatchObject({
      relationLabel: "Minutes",
      carriesVolume: false,
      annotation: false,
    });
  });

  it("claim wire reads its own evidence card", () => {
    const detail = describeEdge("e-claim", nodes, edges);
    expect(detail?.relationLabel).toBe("Claim");
    expect(detail?.evidence.map((item) => item.id)).toEqual(["ev"]);
    expect(detail?.contract).toContain("Attaches a claim");
  });

  it("a claim wire from a non-evidence card carries no claim text", () => {
    const detail = describeEdge("e-badclaim", nodes, edges);
    expect(detail?.evidence).toEqual([]);
    expect(detail?.contract).toContain("carries no claim text");
  });

  it("context wires are annotations, labelled by their kind", () => {
    expect(describeEdge("e-ctx", nodes, edges)).toMatchObject({
      relationLabel: "Annotation: money",
      annotation: true,
      carriesVolume: false,
    });
    expect(describeEdge("e-ctx2", nodes, edges)?.relationLabel).toBe("Annotation: information");
  });

  it("action wire is a preview pointer, not a quantity", () => {
    expect(describeEdge("e-act", nodes, edges)).toMatchObject({ relationLabel: "Targets", carriesVolume: false });
    expect(describeEdge("e-act", nodes, edges)?.contract).toContain("never a saved change");
  });

  it("missing edge, null id and ghost endpoint all describe nothing", () => {
    expect(describeEdge("nope", nodes, edges)).toBeNull();
    expect(describeEdge(null, nodes, edges)).toBeNull();
    expect(describeEdge("e-ghost", nodes, edges)).toBeNull();
  });
});

describe("UX-04 cohort and source on a selected wire", () => {
  it("states that an annotation carries no cohort and a route arm carries its own", () => {
    expect(describeEdge("e-ctx", nodes, edges)?.cohort).toMatchObject({ kind: "none" });
    expect((describeEdge("e-ctx", nodes, edges)?.cohort as { reason: string }).reason).toContain(
      "carries no cohort",
    );
    expect(describeEdge("e-exc", nodes, edges)?.cohort).toEqual({ kind: "arm", arm: "exception" });
    expect(describeEdge("e-std", nodes, edges)?.cohort).toEqual({ kind: "arm", arm: "standard" });
    expect(describeEdge("e-vol", nodes, edges)?.cohort).toEqual({ kind: "whole-route" });
    expect(describeEdge("e-min", nodes, edges)?.cohort.kind).toBe("none");
  });

  it("offers the attached claim's source and anchor, and none for an unanchored claim", () => {
    const anchored = nodes.map((candidate) =>
      candidate.id === "ev"
        ? ({
            ...candidate,
            data: { ...candidate.data, sourceId: "src_1", sourceStart: 4, sourceEnd: 20 },
          } as BoardNode)
        : candidate,
    );
    const withSource = describeEdge("e-ctx", anchored, edges)?.evidence[0];
    expect(withSource).toMatchObject({ sourceId: "src_1", sourceStart: 4, sourceEnd: 20 });
    const withoutSource = describeEdge("e-ctx", nodes, edges)?.evidence[0];
    expect(withoutSource).toMatchObject({ sourceId: null, sourceStart: null, sourceEnd: null });
  });
});
