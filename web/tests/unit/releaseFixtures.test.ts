import { describe, expect, it } from "vitest";
import schema13 from "../../../fixtures/release/schema13-ambiguous/graph.v1.json";
import feeVariants from "../../../fixtures/release/fee-variants/graphs.json";
import duplicateTitle from "../../../fixtures/release/duplicate-title/graph.json";
import panelSource from "../../src/panels/ActionPanel.tsx?raw";
import { localSelection } from "../../src/domain/documents";
import { hydrateDraft } from "../../src/domain/hydrate";
import { permissionsFor } from "../../src/domain/permittedFacts";
import { projectGraph } from "../../src/domain/project";
import { semanticDigest } from "../../src/domain/semantic";
import type { BoardEdge, BoardNode } from "../../src/domain/types";
import { resolveVariableCost } from "../../src/domain/variableCost";

/**
 * W7c / D-74: the release fixtures the web suite can read directly.
 *
 * (1) the saved schema-13 project's ambiguous legacy fee and the new-format fee
 *     variants; (4) the duplicate-title board; and the D-75 stable-id permutation
 *     property over the same fixtures.
 */

function load(name: string): any {
  const fixtures: Record<string, unknown> = {
    "schema13-ambiguous/graph.v1.json": schema13,
    "fee-variants/graphs.json": feeVariants,
    "duplicate-title/graph.json": duplicateTitle,
  };
  if (!(name in fixtures)) throw new Error("no release fixture " + name);
  return fixtures[name];
}

function nodesOf(graph: any): BoardNode[] {
  return graph.nodes as unknown as BoardNode[];
}

function edgesOf(graph: any): BoardEdge[] {
  return graph.edges as unknown as BoardEdge[];
}

function card(nodes: BoardNode[], id: string): BoardNode {
  const found = nodes.find((node) => node.id === id);
  if (!found) throw new Error("no card " + id);
  return found;
}

describe("legacy fee reading from the saved schema-13 project", () => {
  const graph = load("schema13-ambiguous/graph.v1.json");

  it("keeps a null fee with no basis as an ambiguous legacy record", () => {
    const economics = card(nodesOf(graph), "econ-renewal");
    const reading = resolveVariableCost(economics.data);
    expect("variableBasis" in economics.data).toBe(false);
    expect(economics.data.variableCentsPerUnit).toBeNull();
    // The one reading that does not invent an intent: the cost stays unknown and
    // the engine receives null, so money is withheld rather than zero.
    expect(reading.basis).toBe("legacy_unspecified");
    expect(reading.cents).toBeNull();
    expect(reading.engineValue).toBeNull();
    expect(reading.diagnostic).toContain("never stated a per-unit cost");
  });

  it("does not let a legacy record read as excluded or as a known zero", () => {
    const reading = resolveVariableCost({ variableCentsPerUnit: null });
    expect(reading.basis).not.toBe("excluded");
    expect(reading.basis).not.toBe("known");
    expect(reading.engineValue).not.toBe(0);
    expect(reading.engineValue).not.toBeUndefined();
  });
});

describe("new-format fee variants", () => {
  const fixture = load("fee-variants/graphs.json");

  it("round-trips each declared intent with the reading the fixture versions", () => {
    expect(fixture.variants).toHaveLength(3);
    for (const variant of fixture.variants) {
      const economics = card(nodesOf(variant.graph), "econ-quote");
      const reading = resolveVariableCost(economics.data);
      expect(reading.basis, variant.id).toBe(variant.expected.basis);
      expect(reading.cents, variant.id).toBe(variant.expected.cents);
      if (variant.expected.basis === "unknown") {
        expect(reading.engineValue, variant.id).toBeNull();
      } else if (variant.expected.basis === "excluded") {
        expect(reading.engineValue, variant.id).toBeUndefined();
      } else {
        expect(reading.engineValue, variant.id).toBe(0);
        expect(reading.cents, variant.id).toBe(0);
      }
    }
  });

  it("reads a known zero as a value, not as an absent charge", () => {
    const zero = fixture.variants.find((item: { id: string }) => item.id === "new-known-zero");
    const reading = resolveVariableCost(card(nodesOf(zero.graph), "econ-quote").data);
    expect(reading.basis).toBe("known");
    expect(Number.isFinite(reading.engineValue as number)).toBe(true);
    expect(reading.engineValue).toBe(0);
    const excluded = fixture.variants.find((item: { id: string }) => item.id === "new-excluded");
    expect(resolveVariableCost(card(nodesOf(excluded.graph), "econ-quote").data).engineValue)
      .toBeUndefined();
  });
});

describe("duplicate-title board", () => {
  const fixture = load("duplicate-title/graph.json");
  const nodes = nodesOf(fixture.graph);
  const edges = edgesOf(fixture.graph);
  const titleOf = (id: string) => card(nodes, id).data.title;

  it("has two cards sharing a title and distinct ids, and the board remains legal", () => {
    for (const [title, ids] of Object.entries(fixture.repeated_titles as Record<string, string[]>)) {
      expect(new Set(ids).size, title).toBe(2);
      for (const id of ids) expect(titleOf(id), id).toBe(title);
    }
    const ids = nodes.map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("resolves a claim by its source id, not by its title", () => {
    const permissions = permissionsFor(nodes, {
      sources: [
        { id: "src-memo-a", share_scope: "private" },
        { id: "src-memo-b", share_scope: "shareable" },
      ],
    });
    // Both cards are titled "Approval record"; only the one attached to the
    // shareable source may leave.
    expect(permissions.claimVisible(card(nodes, "ev-approval-a"))).toBe(false);
    expect(permissions.claimVisible(card(nodes, "ev-approval-b"))).toBe(true);
    expect(permissions.claimScope(card(nodes, "ev-approval-a"))).toBe("private");
    expect(permissions.claimScope(card(nodes, "ev-approval-b"))).toBe("shareable");
  });

  it("continues the card a step names by id, leaving the same-titled neighbour alone", () => {
    const before = JSON.parse(JSON.stringify(nodes));
    const hydration = hydrateDraft(
      nodes,
      edges,
      {
        trigger: "Renewal quotes",
        outcome: "Renewal outcome",
        steps: [
          {
            key: "s1",
            title: "Approval check",
            actor: "Desk B",
            tag: "approval",
            retain_id: "process-approval-b",
          },
        ],
        citations: [],
      },
      { nextNodeNumber: 12, retain: {} },
    );
    expect(hydration.retainedNumbers.map((row) => row.nodeId)).toContain("process-approval-b");
    expect(hydration.retainedNumbers.map((row) => row.nodeId)).not.toContain("process-approval-a");
    const continued = card(hydration.nodes, "process-approval-b");
    expect(continued.data.actor).toBe("Desk B");
    expect(continued.data.title).toBe("Approval check");
    // The same-titled card it did not name is untouched: no field was written to
    // the first matching title.
    expect(card(hydration.nodes, "process-approval-a")).toEqual(card(before, "process-approval-a"));
    expect(hydration.nodes).toHaveLength(nodes.length);
  });

  it("names the open title-keyed paths instead of pretending they are safe", () => {
    // localSelection returns claim *titles*, so a document cannot say which of
    // the two cards it selected (web/src/domain/documents.ts:153). This is a
    // recorded property, not a passing guarantee.
    const selection = localSelection(nodes);
    expect(selection.claims).toEqual(["Approval record", "Approval record"]);

    // The preview panel maps a step without retain_id to the first unused
    // same-titled process card (web/src/panels/ActionPanel.tsx:184). The fixture
    // is what would make that default ambiguous, so the guard is expected to
    // fail until the panel resolves by id only; when it passes, this test fails
    // and the fixture note must be promoted.
    // The panel prefers retain_id and, when it falls back to a title, refuses an
    // ambiguous match instead of continuing the first same-titled card.
    expect(panelSource).toContain("matches.length === 1");
    expect(panelSource).not.toMatch(/const byTitle = processNodes\.find\(/);
  });
});

describe("stable-id permutation property", () => {
  const fixture = load("fee-variants/graphs.json");
  const variant = fixture.variants.find((item: { id: string }) => item.id === "new-known-zero");
  const nodes = nodesOf(variant.graph);
  const edges = edgesOf(variant.graph);

  function permuted() {
    const copy = JSON.parse(JSON.stringify(variant.graph));
    return {
      nodes: (copy.nodes as any[]).slice().reverse().map((node, index) => ({
        ...node,
        position: { x: 900 + index * 41, y: 1200 - index * 17 },
      })) as unknown as BoardNode[],
      edges: (copy.edges as any[]).slice().reverse() as unknown as BoardEdge[],
    };
  }

  it("leaves the projection and the semantic digest unchanged", () => {
    const base = projectGraph(nodes, edges, 10);
    const other = permuted();
    const after = projectGraph(other.nodes, other.edges, 10);
    expect(base.result).not.toBeNull();
    expect(JSON.stringify(after.result)).toBe(JSON.stringify(base.result));
    expect(after.diagnostics).toEqual(base.diagnostics);
    expect(semanticDigest(other.nodes, other.edges)).toBe(semanticDigest(nodes, edges));
  });

  it("still changes when a real input changes", () => {
    const changed = nodes.map((node) =>
      node.id === "process-quote"
        ? { ...node, data: { ...node.data, activeSeconds: 4000 } }
        : node,
    );
    const base = projectGraph(nodes, edges, 10);
    const after = projectGraph(changed, edges, 10);
    expect(JSON.stringify(after.result)).not.toBe(JSON.stringify(base.result));
    expect(semanticDigest(changed, edges)).not.toBe(semanticDigest(nodes, edges));
  });

  it("keeps a tie between two candidate orders (no array order decides)", () => {
    const base = projectGraph(nodes, edges, 10);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const shuffled = nodes.slice().sort((left, right) =>
        (left.id + attempt).localeCompare(right.id + attempt),
      );
      const shuffledEdges = edges.slice().sort((left, right) =>
        (right.id + attempt).localeCompare(left.id + attempt),
      );
      expect(JSON.stringify(projectGraph(shuffled, shuffledEdges, 10).result)).toBe(
        JSON.stringify(base.result),
      );
    }
  });
});
