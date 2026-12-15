import { describe, expect, it } from "vitest";
import { flipSplitCases } from "../../src/domain/counterfactual";
import { sideOf } from "../../src/domain/compare";
import { verdictState } from "../../src/domain/counterfactual";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardEdge, BoardNode } from "../../src/domain/types";

function patch(id: string, data: Record<string, unknown>, nodes: BoardNode[] = seedNodes): BoardNode[] {
  return nodes.map((node) => (node.id === id ? { ...node, data: { ...node.data, ...data } } : node));
}

const left = (nodes: BoardNode[] = seedNodes, edges: BoardEdge[] = seedEdges) =>
  sideOf({ name: "Baseline", nodes, edges, requestedUnits: 6 });
const right = (nodes: BoardNode[] = seedNodes, edges: BoardEdge[] = seedEdges) =>
  sideOf({ name: "Fork", nodes, edges, requestedUnits: 6 });

describe("verdictState: paused", () => {
  it("does not compare a paused branch and names it", () => {
    const state = verdictState({ left: left(), right: right(), paused: { right: true } });
    expect(state).toMatchObject({
      state: "paused",
      pausedSides: ["right"],
      message: "Fork is paused; a paused branch is not compared.",
      smallestMissingMeasurement: null,
      owner: null,
    });
  });

  it("names both when both are paused, and wins over every other state", () => {
    const broken = right(seedNodes.filter((node) => node.id !== "score"), seedEdges);
    const state = verdictState({ left: left(), right: broken, paused: { left: true, right: true } });
    expect(state.state).toBe("paused");
    expect(state.message).toBe("Baseline and Fork are paused; a paused branch is not compared.");
  });
});

describe("verdictState: tie", () => {
  it("is a valid answer for two routes equal on every measure", () => {
    const state = verdictState({ left: left(), right: right() });
    expect(state.state).toBe("tie");
    expect(state.message).toBe("The routes tie on every chosen measure; a tie is a valid answer.");
    expect(state.smallestMissingMeasurement).toBeNull();
    expect(state.wins).toBeUndefined();
  });
});

describe("verdictState: disputed evidence", () => {
  const contradicted = (extra: Record<string, unknown> = {}) =>
    right(patch("proof-evidence", { review: "contradicted", ...extra }));

  it("blocks a verdict on a contradicted claim and asks for a reviewer decision", () => {
    const state = verdictState({ left: left(), right: contradicted({ reviewer: "Ana" }) });
    expect(state.state).toBe("disputed_evidence");
    expect(state.smallestMissingMeasurement).toBe("A reviewer decision on the claim “Proof approval” (Fork)");
    expect(state.owner).toBe("Ana");
    expect(state.disputed).toEqual([{ side: "right", nodeId: "proof-evidence", title: "Proof approval" }]);
    expect(state.message).toBe("1 disputed item blocks a verdict, starting with “Proof approval” on Fork.");
  });

  it("falls back to the demand's decision owner, then to a generic reviewer", () => {
    expect(verdictState({ left: left(), right: contradicted() }).owner).toBe("Shop owner");
    const noOwner = patch("demand", { decisionOwner: undefined }, patch("proof-evidence", { review: "contradicted" }));
    expect(verdictState({ left: left(), right: right(noOwner) }).owner).toBe("the claim reviewer");
  });

  it("treats a disputed field as disputed evidence too", () => {
    const nodes = patch("print", { provenance: { activeSeconds: "disputed" } });
    const state = verdictState({ left: left(nodes), right: right() });
    expect(state.state).toBe("disputed_evidence");
    expect(state.smallestMissingMeasurement).toBe("A measured value for activeSeconds on “Print labels” (Baseline)");
    expect(state.owner).toBe("Shop operator");
  });

  it("looks only at the decisive claims when the caller names them", () => {
    const ignored = verdictState({ left: left(), right: contradicted(), decisiveClaimIds: ["some-other-claim"] });
    expect(ignored.state).toBe("tie");
    const named = verdictState({ left: left(), right: contradicted(), decisiveClaimIds: ["proof-evidence"] });
    expect(named.state).toBe("disputed_evidence");
  });

  it("does not call an assumed or unresolved claim disputed", () => {
    expect(verdictState({ left: left(), right: right(patch("proof-evidence", { review: "unresolved" })) }).state).toBe("tie");
  });
});

describe("verdictState: incomplete graph", () => {
  it("names the first structural gap on the side that cannot compute", () => {
    const noOutcome = right(seedNodes.filter((node) => node.id !== "score"));
    const state = verdictState({ left: left(), right: noOutcome });
    expect(state.state).toBe("incomplete_graph");
    expect(state.smallestMissingMeasurement).toBe("An outcome card naming who pays on Fork");
    expect(state.owner).toBe("the branch author");
    expect(state.message).toBe("Fork cannot compute a result yet, so there is nothing to compare.");
    expect(state.reasons).toEqual(["Add one economics card so the route has a payer."]);
  });

  it("names a broken volume path", () => {
    const cut = right(seedNodes, seedEdges.filter((edge) => edge.id !== "flow-print-score"));
    const state = verdictState({ left: left(), right: cut });
    expect(state.state).toBe("incomplete_graph");
    expect(state.smallestMissingMeasurement).toBe("One unbroken volume path from demand to outcome on Fork");
  });

  it("names both sides when neither can compute", () => {
    const state = verdictState({ left: left([], []), right: right([], []) });
    expect(state.state).toBe("incomplete_graph");
    expect(state.message).toBe("Baseline and Fork cannot compute a result yet, so there is nothing to compare.");
  });

  it("refuses to compare branches that describe different cases", () => {
    const usd = right(patch("score", { currency: "USD" }));
    const state = verdictState({ left: left(), right: usd });
    expect(state.state).toBe("incomplete_graph");
    expect(state.reasons).toEqual(["The currencies differ."]);
    expect(state.smallestMissingMeasurement).toBe("Make both branches state the same case terms: The currencies differ.");
    expect(state.owner).toBe("the branch author");
  });

  it("names the unknown input behind a missing mandatory measure, with its owner", () => {
    const unpriced = right(patch("demand", { unitPriceCents: null }));
    const state = verdictState({ left: left(), right: unpriced });
    expect(state.state).toBe("incomplete_graph");
    expect(state.reasons).toEqual(["Fork weekly contribution"]);
    expect(state.smallestMissingMeasurement).toBe("Selling price per unit on Fork");
    expect(state.owner).toBe("Shop owner");
  });

  it("names an unknown process time and its owner first", () => {
    const blank = right(patch("print", { activeSeconds: null }));
    const state = verdictState({ left: left(), right: blank });
    expect(state.state).toBe("incomplete_graph");
    expect(state.smallestMissingMeasurement).toBe("Active time per case for “Print labels” on Fork");
    expect(state.owner).toBe("Shop operator");
  });
});

describe("verdictState: unknown buyer threshold", () => {
  const noDeadline = (nodes: BoardNode[]) => patch("demand", { buyerMaxDays: null }, nodes);

  it("flags a promise with no buyer deadline and asks the decision owner", () => {
    const state = verdictState({ left: left(noDeadline(seedNodes)), right: right(noDeadline(seedNodes)) });
    expect(state.state).toBe("unknown_buyer_threshold");
    expect(state.smallestMissingMeasurement).toBe("The buyer's maximum acceptable delivery days on Baseline");
    expect(state.owner).toBe("Shop owner");
    expect(state.reasons).toEqual([
      "Baseline promises 2 days against no buyer deadline.",
      "Fork promises 2 days against no buyer deadline.",
    ]);
  });

  it("names only the side that lacks it", () => {
    const state = verdictState({ left: left(), right: right(noDeadline(seedNodes)) });
    expect(state.state).toBe("unknown_buyer_threshold");
    expect(state.message).toBe(
      "The buyer's latest acceptable delivery is not recorded on Fork, so the delivery gate cannot pass or fail.",
    );
    expect(state.smallestMissingMeasurement).toBe("The buyer's maximum acceptable delivery days on Fork");
  });

  it("is not raised when no promise or deadline exists at all", () => {
    const none = patch("demand", { buyerMaxDays: null, promisedDays: null });
    expect(verdictState({ left: left(none), right: right(none) }).state).toBe("tie");
  });
});

describe("verdictState: comparable", () => {
  it("reports where the alternative wins", () => {
    // Cheaper material: contribution rises, nothing else moves.
    const state = verdictState({ left: left(), right: right(patch("print", { unitCents: 2500 })) });
    expect(state.state).toBe("comparable");
    expect(state.leader).toBe("right");
    expect(state.wins).toEqual(["weekly contribution"]);
    expect(state.loses).toEqual([]);
    expect(state.message).toBe(
      "Fork dominates Baseline: feasible, at least as good on every chosen measure and better on weekly contribution.",
    );
    expect(state.smallestMissingMeasurement).toBeNull();
    expect(state.owner).toBeNull();
  });

  it("reports where the baseline stays ahead", () => {
    const state = verdictState({ left: left(patch("print", { unitCents: 2500 })), right: right() });
    expect(state.state).toBe("comparable");
    expect(state.leader).toBe("left");
    expect(state.wins).toEqual([]);
    expect(state.loses).toEqual(["weekly contribution"]);
  });

  it("reports a trade-off: cheaper but a longer promise", () => {
    const cheaperSlower = patch("demand", { promisedDays: 4 }, patch("print", { unitCents: 2500 }));
    const state = verdictState({ left: left(), right: right(cheaperSlower) });
    expect(state.state).toBe("comparable");
    expect(state.leader).toBe("tradeoff");
    expect(state.wins).toEqual(["weekly contribution"]);
    expect(state.loses).toEqual(["promise days"]);
  });

  it("shows overflow in a pool as a loss even when a measure looks better", () => {
    // Half the capacity: the fork serves fewer orders, spends fewer minutes, and the pool is over its limit.
    const squeezed = right(patch("operator-pool", { availableSeconds: 3000 }));
    const state = verdictState({ left: left(), right: squeezed });
    expect(state.state).toBe("comparable");
    expect(state.leader).toBe("tradeoff");
    expect(state.loses).toContain("served units");
    expect(state.loses).toContain("operator over capacity");
    expect(state.wins).toContain("operator minutes");
  });

  it("uses a dominance result the caller already computed", () => {
    const state = verdictState({
      left: left(),
      right: right(patch("print", { unitCents: 2500 })),
      dominance: {
        verdict: "undetermined",
        dominates: false,
        basis: [],
        missing: [],
        reason: "No dominance claim: stub.",
      },
    });
    expect(state.state).toBe("comparable");
    expect(state.leader).toBe("undetermined");
    expect(state.message).toBe("No dominance claim: stub.");
    expect(state.wins).toEqual(["weekly contribution"]);
  });
});

describe("verdictState: precedence", () => {
  it("reports an incomputable side before disputed evidence, and disputed evidence before the buyer deadline", () => {
    const disputed = patch("demand", { buyerMaxDays: null }, patch("proof-evidence", { review: "contradicted" }));
    expect(verdictState({ left: left(), right: right(disputed) }).state).toBe("disputed_evidence");
    const broken = disputed.filter((node) => node.id !== "score");
    expect(verdictState({ left: left(), right: right(broken) }).state).toBe("incomplete_graph");
  });

  it("does not mutate the sides it reads", () => {
    const a = left();
    const b = right(patch("print", { unitCents: 2500 }));
    const before = JSON.stringify([a.nodes, b.nodes, a.edges, b.edges]);
    verdictState({ left: a, right: b });
    expect(JSON.stringify([a.nodes, b.nodes, a.edges, b.edges])).toBe(before);
  });

  it("flipSplitCases preserves missingCases without inflating total cases", () => {
    expect(flipSplitCases(10, 2, 3)).toEqual({ standardCases: 5, exceptionCases: 3 });
  });
});

describe("V1.3 counterfactual: use exact measured values in the explanation", () => {
  it.each([false, true])("keeps the same winner as the supplied exact verdict (negative %s)", (negative) => {
    const high = negative ? "-9007199254740992" : "9007199254740993";
    const low = negative ? "-9007199254740993" : "9007199254740992";
    const a = { ...left(), contributionCents: low, minutesTicks: "9007199254740993" };
    const b = { ...right(), contributionCents: high, minutesTicks: "9007199254740992" };
    const measures = ["weekly contribution", "operator minutes"];
    for (const flip of [false, true]) {
      const verdict = flip ? "left" : "right";
      const result = verdictState({ left: flip ? b : a, right: flip ? a : b,
        dominance: { verdict, dominates: true, basis: measures, missing: [], reason: "Exact inputs" } });
      expect(result).toMatchObject({ state: "comparable", leader: verdict,
        wins: flip ? [] : measures, loses: flip ? measures : [] });
    }
  });
});
