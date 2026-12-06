import { describe, expect, it } from "vitest";
import { capacityInputs, makeItem, masteryOf, scoreItem } from "../../src/domain/mastery";

const inputs = {
  nodeId: "print",
  perOrderMinutes: 12,
  availableMinutes: 100,
  requestedUnits: 10,
};

describe("capacity drill", () => {
  it("computes both phases from frozen inputs", () => {
    expect(makeItem(inputs, "mechanism").expectedUnits).toBe(8);
    expect(makeItem(inputs, "transfer").expectedUnits).toBe(18);
    expect(makeItem(inputs, "mechanism").fingerprint).toBe(makeItem(inputs, "transfer").fingerprint);
    expect(makeItem(inputs, "mechanism").variantId).not.toBe(makeItem(inputs, "transfer").variantId);
  });

  it("scores the two checks independently", () => {
    const item = makeItem(inputs, "mechanism");
    expect(scoreItem(item, "8", "operator").score).toBe(2);
    expect(scoreItem(item, "8", "machine").score).toBe(1);
    expect(scoreItem(item, "9", "operator").score).toBe(1);
    expect(scoreItem(item, "7.5", "operator").score).toBe(1);
  });

  it("needs both phases, distinct variants and no assistance", () => {
    const mechanism = makeItem(inputs, "mechanism");
    const transfer = makeItem(inputs, "transfer");
    const fingerprint = mechanism.fingerprint;
    const pass = (phase: "mechanism" | "transfer", assisted = false) => ({
      phase,
      variant_id: phase === "mechanism" ? mechanism.variantId : transfer.variantId,
      input_fingerprint: fingerprint,
      score: 2,
      assisted,
    });

    expect(masteryOf([pass("mechanism")], fingerprint).green).toBe(false);
    expect(masteryOf([pass("mechanism"), pass("mechanism")], fingerprint).reason).toContain(
      "transfer still open",
    );
    expect(masteryOf([pass("mechanism"), pass("transfer", true)], fingerprint).green).toBe(false);
    expect(masteryOf([pass("mechanism"), pass("transfer")], fingerprint).green).toBe(true);
    expect(masteryOf([pass("mechanism"), pass("transfer")], "cap|12|90|10|print").green).toBe(false);
  });

  it("finds the graph inputs and refuses an unknown pool", () => {
    const nodes = [
      {
        id: "print",
        type: "card" as const,
        position: { x: 0, y: 0 },
        data: { family: "process" as const, title: "Print", activeSeconds: 720, batchSize: 1 },
      },
      {
        id: "pool",
        type: "card" as const,
        position: { x: 0, y: 0 },
        data: { family: "constraint" as const, title: "Pool", availableSeconds: 6000 },
      },
    ];
    expect(capacityInputs(nodes, 10)).toEqual({
      nodeId: "print",
      perOrderMinutes: 12,
      availableMinutes: 100,
      requestedUnits: 10,
    });
    expect(capacityInputs(nodes.map((node) => node.id === "pool" ? { ...node, data: { ...node.data, availableSeconds: null } } : node), 10)).toBeNull();
  });
});
