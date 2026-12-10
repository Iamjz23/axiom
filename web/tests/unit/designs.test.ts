import { describe, expect, it } from "vitest";
import { packById } from "../../src/domain/packs";
import { instantiatePack } from "../../src/domain/packs/instantiate";
import { buildDesignSet } from "../../src/domain/designs";
import type { BoardNode } from "../../src/domain/types";

/**
 * Handbook M4.2: three designs for the same case, each with a claimant, a
 * beneficiary and the party absorbing added work; every ratio is a labelled
 * assumption; the comparison may keep current practice or choose the low-tech
 * change; the assisted design pays for failures, retries and the handoff; an
 * ownership change without evidence is rejected by name.
 */
function graph(packId: string) {
  const pack = packById(packId)!;
  const seed = instantiatePack(pack);
  const requested =
    pack.graph.nodes.find((node) => node.data.family === "demand")?.data.requestedUnits ?? 0;
  return { nodes: seed.nodes, edges: seed.edges, requested };
}

function grantClerkAuthority(nodes: BoardNode[]): BoardNode[] {
  return [
    ...nodes,
    {
      id: "ap-clerk-authority",
      type: "card",
      position: { x: 0, y: 0 },
      data: {
        family: "evidence",
        title: "Clerk release authority",
        quote: "The AP clerk may release matched exceptions without a second signature.",
        review: "supported",
        subject: "release authority",
        direction: "grants release authority",
      },
    } as BoardNode,
  ];
}

describe("competing designs", () => {
  it("produces three designs with claimants, burdens, assumptions and provenance", () => {
    const ap = graph("ap-exception");
    const set = buildDesignSet(ap.nodes, ap.edges, ap.requested);
    expect(set.designs).toHaveLength(3);
    for (const design of set.designs) {
      expect(design.claimant.length).toBeGreaterThan(0);
      expect(design.beneficiary.length).toBeGreaterThan(0);
      expect(design.burdenParty.length).toBeGreaterThan(0);
      // Current practice says it applies no ratio; the two mechanisms carry
      // their own labelled assumptions.
      if (design.kind === "current_practice") {
        expect(design.assumptions.length).toBeGreaterThan(0);
        expect(design.assumptions.join(" ")).toContain("No ratio is assumed");
      } else if (!design.rejected) {
        expect(design.assumptions.length).toBeGreaterThan(0);
        expect(design.assumptions.join(" ")).toContain("Assumption:");
      }
    }
    expect(set.provenanceComplete).toBe(true);
    expect(set.winner).toBe("current_practice");
    expect(set.statement).toContain("Current practice wins");
    // Every ratio is labelled, and every design names who carries the work.
    expect(set.statement).toContain("Every ratio is a labelled assumption");
    expect(set.designs.every((design) => design.burdenParty.length > 0)).toBe(true);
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

  it("permits the same change when a claim names the role and its authority, and lets low-tech win", () => {
    const ap = graph("ap-exception");
    // The prefilled gate is undecided by construction; deciding it is a stated
    // what-if, named in the statement, not an assumption folded into the run.
    const set = buildDesignSet(grantClerkAuthority(ap.nodes), ap.edges, ap.requested, {
      gateStates: { prefilled_evidence_checked: "pass" },
    });
    expect(set.decidedGates).toEqual(["prefilled_evidence_checked"]);
    expect(set.statement).toContain("stated what-if");
    const lowTech = set.designs.find((design) => design.kind === "low_tech")!;
    expect(lowTech.authorityChanges[0].permitted).toBe(true);
    expect(lowTech.rejected).toBeNull();
    expect(lowTech.result).not.toBeNull();
    // 18 completions against current practice's 15: the low-tech change wins on
    // served cases without any machine.
    expect(lowTech.result?.units).toBe(18);
    expect(set.winner).toBe("low_tech");
    expect(set.statement).toContain("low-tech process change wins");
  });

  it("does not let a substring such as 'authority' reassign the release", () => {
    // The claim names release authority but not the receiving role, so it is
    // not a delegation to that role.
    const ap = graph("ap-exception");
    const vague: BoardNode = {
      id: "vague-authority",
      type: "card",
      position: { x: 0, y: 0 },
      data: {
        family: "evidence",
        title: "Authority note",
        quote: "Release authority sits with the finance manager.",
        review: "supported",
        subject: "authority",
        direction: "mentions authority",
      },
    } as BoardNode;
    const set = buildDesignSet([...ap.nodes, vague], ap.edges, ap.requested);
    expect(set.designs.find((design) => design.kind === "low_tech")?.rejected).toContain(
      "release authority",
    );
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

  it("makes the assisted design pay for failures, retries and the handoff", () => {
    const ap = graph("ap-exception");
    const set = buildDesignSet(ap.nodes, ap.edges, ap.requested);
    const assisted = set.designs.find((design) => design.kind === "ai_assisted")!;
    const preview = assisted.preview!;
    const machine = preview.addNodes.find((node) => node.data.title === "Machine draft")!;
    // The machine is in its own pool, never the reviewer's.
    expect(machine.data.resourceId).toBe("machine");
    expect(machine.data.reworkBps).toBeGreaterThan(0);
    expect(machine.data.repeatCents).toBeGreaterThan(0);
    expect(machine.data.rateCentsPerHour).toBeGreaterThan(0);
    // The reviewer's own pool pays for the check, the handoff and the manual redo.
    const review = preview.patches.find((patch) => patch.field === "activeSeconds")!;
    expect(Number(review.after)).toBeGreaterThan(Math.round(Number(review.before) * 0.85));
    expect(preview.patches.find((patch) => patch.field === "reworkBps")).toBeTruthy();
    expect(preview.addedLoad.seconds).toBeGreaterThan(0);
    expect(preview.addedLoad.owner).toContain("AP reviewer");
    // Every ratio is an assumption, including the retry and handoff numbers.
    expect(assisted.assumptions.join(" ")).toContain("retried");
    expect(assisted.assumptions.join(" ")).toContain("handoff");
    expect(preview.assumptions.every((line) => line.startsWith("Assumption:"))).toBe(true);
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
