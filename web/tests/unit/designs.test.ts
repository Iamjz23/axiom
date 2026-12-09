import { describe, expect, it } from "vitest";
import { packById } from "../../src/domain/packs";
import { instantiatePack } from "../../src/domain/packs/instantiate";
import { buildDesignSet } from "../../src/domain/designs";
import type { BoardNode } from "../../src/domain/types";

/**
 * Handbook M4.2: three designs for the same case, each with a claimant, a
 * beneficiary and the party absorbing added work; provenance on every input; the
 * comparison may keep current practice; an ownership change without evidence is
 * rejected by name.
 */
function graph(packId: string) {
  const pack = packById(packId)!;
  const seed = instantiatePack(pack);
  const requested = pack.graph.nodes.find((node) => node.data.family === "demand")?.data.requestedUnits ?? 0;
  return { nodes: seed.nodes, edges: seed.edges, requested };
}

describe("competing designs", () => {
  it("produces three designs with claimants, burdens and provenance", () => {
    const ap = graph("ap-exception");
    const set = buildDesignSet(ap.nodes, ap.edges, ap.requested);
    expect(set.designs).toHaveLength(3);
    for (const design of set.designs) {
      expect(design.claimant.length).toBeGreaterThan(0);
      expect(design.beneficiary.length).toBeGreaterThan(0);
      expect(design.burdenParty.length).toBeGreaterThan(0);
    }
    expect(set.provenanceComplete).toBe(true);
    expect(set.winner).toBe("current_practice");
    expect(set.statement).toContain("Current practice wins");
  });

  it("rejects an ownership change the evidence does not grant", () => {
    const ap = graph("ap-exception");
    const set = buildDesignSet(ap.nodes, ap.edges, ap.requested);
    const lowTech = set.designs.find((design) => design.kind === "low_tech")!;
    expect(lowTech.authorityChanges).toHaveLength(1);
    expect(lowTech.authorityChanges[0].permitted).toBe(false);
    expect(lowTech.authorityChanges[0].reason).toContain("release authority");
    expect(lowTech.rejected).toContain("release authority");
    expect(lowTech.result).toBeNull();
    expect(set.statement).toContain("release authority");
  });

  it("permits the same change when a claim names the role and its authority", () => {
    const ap = graph("ap-exception");
    const granted: BoardNode = {
      id: "ap-clerk-authority",
      type: "card",
      position: { x: 0, y: 0 },
      data: {
        family: "evidence",
        title: "Clerk release authority",
        quote: "The AP clerk may release matched exceptions without a second signature.",
        review: "supported",
        subject: "release authority",
        direction: "grants authority",
      },
    } as BoardNode;
    const set = buildDesignSet([...ap.nodes, granted], ap.edges, ap.requested);
    const lowTech = set.designs.find((design) => design.kind === "low_tech")!;
    expect(lowTech.authorityChanges[0].permitted).toBe(true);
    expect(lowTech.rejected).toBeNull();
    expect(lowTech.result).not.toBeNull();
  });

  it("names the assisted design as not comparable while its gate is undecided", () => {
    const ap = graph("ap-exception");
    const set = buildDesignSet(ap.nodes, ap.edges, ap.requested);
    const assisted = set.designs.find((design) => design.kind === "ai_assisted")!;
    expect(assisted.rejected).toBeNull();
    // The machine gate is undecided, so the run cannot be counted as a release.
    expect(assisted.result?.units).toBeNull();
    expect(["unknown", "blocked"]).toContain(assisted.result?.status);
    expect(set.statement).toContain("not comparable");
  });

  it("keeps current practice when a low-tech change cannot move work", () => {
    const retail = graph("retail-order");
    const set = buildDesignSet(retail.nodes, retail.edges, retail.requested);
    const lowTech = set.designs.find((design) => design.kind === "low_tech")!;
    expect(lowTech.rejected).toContain("same pool");
    expect(set.winner).toBe("current_practice");
    expect(set.statement).toContain("same pool");
  });
});
