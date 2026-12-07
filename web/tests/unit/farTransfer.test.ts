import { describe, expect, it } from "vitest";
import {
  FAR_CASES,
  crossSectorItem,
  farCapacity,
  farCaseFor,
  makeFarItem,
} from "../../src/domain/farTransfer";
import { seedNodes } from "../../src/domain/seed";

/**
 * Handbook section 8, "Practice that measures transfer": far transfer changes
 * sector and vocabulary while preserving the causal structure, and asks what
 * carries over and which input must be remeasured locally. The answers are the
 * engine's, so a hand-written key cannot drift from the arithmetic.
 */
describe("far transfer", () => {
  it("keys every catalogue case from the engine, not from a hand count", () => {
    for (const caseOf of FAR_CASES) {
      const capacity = farCapacity(caseOf);
      const item = makeFarItem("seed", "mechanism", caseOf)!;
      expect(item.expectedA, caseOf.id).toBe(String(capacity.now));
      expect(item.expectedB, caseOf.id).toBe(caseOf.resourceId);
      // 42 reviewer minutes at 3 minutes each is 14, not the 20 requested.
      expect(capacity.now, caseOf.id).toBeLessThanOrEqual(caseOf.requested);
    }
  });

  it("changes one condition and the answer with it", () => {
    const caseOf = FAR_CASES[0];
    const mechanism = makeFarItem("seed", "mechanism", caseOf)!;
    const transfer = makeFarItem("seed", "transfer", caseOf)!;
    expect(Number(transfer.expectedA)).toBeGreaterThanOrEqual(Number(mechanism.expectedA));
    expect(transfer.question).toContain("120 more");
    expect(transfer.variantId).not.toBe(mechanism.variantId);
  });

  it("names the other sector and the input to remeasure", () => {
    const caseOf = FAR_CASES[0];
    const item = makeFarItem("seed", "mechanism", caseOf)!;
    expect(item.question).toContain(caseOf.sector);
    expect(item.context).toContain("same mechanism");
    expect(item.context).toContain(caseOf.remeasure);
    expect(item.family).toBe("cross_sector");
  });

  it("picks the same case for the same branch and anchors to a real node", () => {
    const first = crossSectorItem(seedNodes, "mechanism")!;
    const second = crossSectorItem(seedNodes, "mechanism")!;
    expect(first.variantId).toBe(second.variantId);
    // The drill anchor must exist in the branch, so the attempt can be stored.
    expect(seedNodes.some((node) => node.id === first.nodeId)).toBe(true);
    expect(farCaseFor("print|6|order").id).toBe(farCaseFor("print|6|order").id);
  });

  it("returns nothing when the branch has no card to anchor to", () => {
    expect(crossSectorItem([], "mechanism")).toBeNull();
  });
});
