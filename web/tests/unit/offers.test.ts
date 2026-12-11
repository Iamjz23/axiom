import { describe, expect, it } from "vitest";
import { factsFrom } from "../../src/domain/documents";
import { compareOffers, offerProblems, seedOfferOptions } from "../../src/domain/offers";
import { projectGraph } from "../../src/domain/project";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardNode, PilotOffer } from "../../src/domain/types";

/**
 * Handbook M4.3: the offer names its buyer, alternative, switching cost,
 * purchase authority, scope and kill question; shapes compare only under one
 * payer and paid outcome; a proposed fee adds nothing to recorded collections.
 */
function offer(overrides: Partial<PilotOffer> = {}): PilotOffer {
  return {
    feeCents: 250_000,
    deliverable: "A dated diagnosis.",
    duration: "two weeks",
    ownerInputs: "one operator interview",
    paymentTrigger: "on delivery",
    successRule: "the constraint is named",
    stopRule: "the evidence stops arriving",
    rollback: "return the fee",
    shape: "diagnostic",
    buyer: "Finance function",
    buyerAlternative: "a spreadsheet review",
    switchingCost: "two days of staff time",
    purchaseAuthority: "Finance director",
    quotedScope: "one release queue",
    killQuestion: "Would the release owner change one gate if the diagnosis named it?",
    ...overrides,
  };
}

function withOffer(nodes: BoardNode[], pilotOffer: PilotOffer | null): BoardNode[] {
  return nodes.map((node) =>
    node.data.family === "economics"
      ? ({ ...node, data: { ...node.data, pilotOffer: pilotOffer ?? undefined } } as BoardNode)
      : node,
  );
}

describe("commercial offers", () => {
  it("names what an offer must state", () => {
    const problems = offerProblems({
      ...offer(),
      buyer: "",
      buyerAlternative: "",
      switchingCost: "",
      purchaseAuthority: "",
      quotedScope: "",
      killQuestion: "",
    });
    expect(problems).toHaveLength(6);
    expect(problems.join(" ")).toContain("who pays");
    expect(offerProblems(offer())).toEqual([]);
  });

  it("does not accept a three-character stub or a placeholder as a term", () => {
    expect(offerProblems(offer({ buyerAlternative: "abc" }))).toEqual(["Name what the buyer would otherwise do."]);
    expect(offerProblems(offer({ purchaseAuthority: "TBD" }))).toHaveLength(1);
    expect(offerProblems(offer({ switchingCost: "n/a" }))).toHaveLength(1);
    expect(offerProblems(offer({ buyer: "x" }))).toEqual(["Name who pays."]);
    expect(offerProblems(offer({ killQuestion: "They would sign it" }))).toEqual([
      "Phrase the kill question as a question.",
    ]);
    expect(offerProblems(offer({ buyer: "Acme" }))).toEqual([]);
  });

  it("compares shapes only under the same payer and paid outcome", () => {
    const branch = { payer: "Finance function", paidOutcome: "released exception" };
    const options = seedOfferOptions(offer());
    const comparison = compareOffers(branch, options);
    expect(comparison.comparable).toHaveLength(3);
    expect(comparison.separate).toEqual([]);

    const foreignPayer = compareOffers(branch, [
      ...options,
      offer({ shape: "recurring", payer: "The supplier" }),
    ]);
    expect(foreignPayer.separate).toHaveLength(1);
    expect(foreignPayer.separate[0].reason).toContain("separate buyer experiment");

    const foreignOutcome = compareOffers(branch, [
      ...options,
      offer({ shape: "recurring", paidOutcome: "fewer escalations" }),
    ]);
    expect(foreignOutcome.separate[0].reason).toContain("different paid outcome");
  });

  it("seeds three shapes from the branch's own offer", () => {
    const options = seedOfferOptions(offer({ buyer: "AP lead" }));
    expect(options.map((entry) => entry.shape)).toEqual(["diagnostic", "workflow_fix", "recurring"]);
    expect(options.every((entry) => entry.buyer === "AP lead")).toBe(true);
    expect(options[0].killQuestion).toBe(offer().killQuestion);
  });

  it("adds zero to recorded collections when a fee is proposed", () => {
    const plain = projectGraph(withOffer(seedNodes, null), seedEdges, 6);
    const free = projectGraph(withOffer(seedNodes, offer({ feeCents: 0 })), seedEdges, 6);
    const priced = projectGraph(withOffer(seedNodes, offer({ feeCents: 500_000 })), seedEdges, 6);
    expect(free.result?.feasible).toEqual(plain.result?.feasible);
    expect(priced.result?.feasible).toEqual(plain.result?.feasible);

    const facts = (feeCents: number) =>
      factsFrom({
        title: "Offers",
        route: "individual",
        requestedUnits: 6,
        nodes: withOffer(seedNodes, offer({ feeCents })),
        projection: priced,
        feeCents,
      });
    expect(facts(500_000).feeCents).toBe(500_000);
    expect(facts(500_000).contribution).toBe(facts(0).contribution);
  });
});
