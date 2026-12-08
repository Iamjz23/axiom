import { describe, expect, it } from "vitest";
import {
  buildPracticeCase,
  changedConstraintOf,
  permittedFactsOf,
} from "../../src/domain/practiceCase";
import { capacityInputs, makeItem } from "../../src/domain/mastery";
import { seedNodes } from "../../src/domain/seed";
import type { BoardNode } from "../../src/domain/types";

const keys = { mechanism: "k1", transfer: "k2" } as never;

const noPrice = seedNodes.map((node) =>
  node.id === "demand" ? { ...node, data: { ...node.data, unitPriceCents: null } } : node,
);

describe("a practice case records what the learner could see", () => {
  // Handbook 8: "Build a PracticeCase from a frozen branch, concept, seed and one
  // changed constraint. Capture what facts the learner was allowed to see."
  it("lists the facts that were visible and the ones that were not", () => {
    const facts = permittedFactsOf(noPrice);
    expect(facts.visible).toContain("requested volume");
    expect(facts.visible).toContain("active time");
    // An absent number is withheld with the honest reason, not silently omitted.
    expect(facts.withheld.map((entry) => entry.fact)).toContain("selling price");
    expect(
      facts.withheld.find((entry) => entry.fact === "selling price")?.reason,
    ).toBe("not recorded on this branch");
  });

  it("records a fact the caller hid, with the reason it was hidden", () => {
    const facts = permittedFactsOf(seedNodes, [
      { fact: "hourly rate", reason: "a private observation produced it" },
    ]);
    expect(facts.visible).not.toContain("hourly rate");
    expect(facts.withheld.find((entry) => entry.fact === "hourly rate")?.reason).toBe(
      "a private observation produced it",
    );
  });

  it("is keyed by the frozen branch, concept and constraint, not by the clock", () => {
    const input = {
      family: "capacity_and_bottleneck",
      branchId: "br-1",
      rev: 4,
      fingerprint: "abc",
      expectedA: "14",
      expectedB: "reviewer",
      nodes: seedNodes,
    };
    const first = buildPracticeCase(input);
    const second = buildPracticeCase({ ...input });
    expect(first.id).toBe(second.id);
    expect(first.id).toContain("br-1");
    // A different revision is a different case.
    expect(buildPracticeCase({ ...input, rev: 5 }).id).not.toBe(first.id);
    // And a different constraint is a different case.
    expect(
      buildPracticeCase({
        ...input,
        changedConstraint: { field: "reviewer minutes", from: 42, to: 48 },
      }).id,
    ).not.toBe(first.id);
  });

  it("names the engine as the authority unless a versioned rule supplied the key", () => {
    const base = {
      family: "capacity_and_bottleneck",
      branchId: "br-1",
      rev: 1,
      fingerprint: "f",
      expectedA: "8",
      expectedB: "operator",
      nodes: seedNodes,
    };
    expect(buildPracticeCase(base).keySource).toBe("engine");
    const ruled = buildPracticeCase({ ...base, ruleVersion: "authority/2026-11" });
    expect(ruled.keySource).toBe("rule");
    expect(ruled.ruleVersion).toBe("authority/2026-11");
  });
});

describe("one changed constraint, chosen reproducibly", () => {
  it("finds the single number a near-transfer case changed", () => {
    const changed = seedNodes.map((node) =>
      node.id === "operator-pool"
        ? { ...node, data: { ...node.data, availableSeconds: 9000 } }
        : node,
    ) as BoardNode[];
    const difference = changedConstraintOf(seedNodes, changed);
    expect(difference).toEqual({ field: "available capacity", from: 6000, to: 9000 });
  });

  it("finds a changed owner when no number moved", () => {
    const reassigned = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, owner: "Reviewer" } } : node,
    ) as BoardNode[];
    expect(changedConstraintOf(seedNodes, reassigned)).toEqual({
      field: "accountable owner",
      from: "Shop operator",
      to: "Reviewer",
    });
  });

  it("reports no change rather than inventing one", () => {
    expect(changedConstraintOf(seedNodes, seedNodes)).toBeNull();
  });
  it("keeps the practice case id inside the column that stores it", () => {
    // The stored field is capped at 200 characters; the drill passes the variant
    // id, which carried the whole fingerprint and overflowed it, so every submit
    // answered 422 and the attempt was never recorded.
    const item = makeItem(
      {
        ...capacityInputs(seedNodes, 10, keys)!,
        changedFact: { label: "reviewer availability", from: "42 minutes", to: "48 minutes" },
        nearTransferDecision: "prefill wins",
      },
      "mechanism",
      "near_transfer",
    )!;
    const built = buildPracticeCase({
      family: item.family,
      branchId: "br-1",
      rev: 1,
      fingerprint: item.fingerprint,
      expectedA: item.expectedA,
      expectedB: item.expectedB,
      nodes: seedNodes,
    });
    expect(built.id.length).toBeLessThanOrEqual(200);
    expect(item.variantId.length).toBeLessThanOrEqual(200);
  });
});
