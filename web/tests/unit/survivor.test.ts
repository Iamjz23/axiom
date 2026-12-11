import { describe, expect, it } from "vitest";
import { nearestSurvivor, survivorMessage } from "../../src/domain/survivor";

const n = (id: string, title = id) => ({ id, data: { title } });
const e = (id: string, source: string, target: string) => ({ id, source, target });

const chain = {
  nodes: [n("a"), n("b"), n("c"), n("d"), n("e")],
  edges: [e("ab", "a", "b"), e("bc", "b", "c"), e("cd", "c", "d"), e("de", "d", "e")],
};

function without(ids: string[]) {
  return {
    nodes: chain.nodes.filter((node) => !ids.includes(node.id)),
    edges: chain.edges.filter((edge) => !ids.includes(edge.source) && !ids.includes(edge.target)),
  };
}

describe("nearestSurvivor", () => {
  it("returns the selection itself when it survived", () => {
    expect(nearestSurvivor({ ...chain, selectedId: "c" }, ["a"], without(["a"]))).toBe("c");
  });

  it("prefers the upstream neighbour when both sides are one wire away", () => {
    expect(nearestSurvivor({ ...chain, selectedId: "c" }, ["c"], without(["c"]))).toBe("b");
  });

  it("puts upstream first even when the downstream neighbour has the lower id", () => {
    const graph = {
      nodes: [n("a-down"), n("s"), n("z-up")],
      edges: [e("w1", "z-up", "s"), e("w2", "s", "a-down")],
    };
    const next = { nodes: [n("a-down"), n("z-up")], edges: [] };
    expect(nearestSurvivor({ ...graph, selectedId: "s" }, ["s"], next)).toBe("z-up");
  });

  it("breaks a tie among several upstream neighbours by id", () => {
    const graph = {
      nodes: [n("y"), n("x"), n("s")],
      edges: [e("w1", "y", "s"), e("w2", "x", "s")],
    };
    expect(nearestSurvivor({ ...graph, selectedId: "s" }, ["s"], { nodes: [n("y"), n("x")], edges: [] })).toBe("x");
  });

  it("prefers a nearer downstream card over a farther upstream one", () => {
    // Remove b and c: a is two wires upstream through b, d is one wire downstream.
    expect(nearestSurvivor({ ...chain, selectedId: "c" }, ["b", "c"], without(["b", "c"]))).toBe("d");
  });

  it("measures through removed cards, because their neighbours are still near", () => {
    const graph = { nodes: [n("a"), n("b"), n("c")], edges: [e("ab", "a", "b"), e("bc", "b", "c")] };
    expect(nearestSurvivor({ ...graph, selectedId: "c" }, ["b", "c"], { nodes: [n("a")], edges: [] })).toBe("a");
  });

  it("falls back to the lowest surviving id when nothing is connected to the selection", () => {
    const graph = { nodes: [n("a"), n("b"), n("z"), n("m")], edges: [e("ab", "a", "b")] };
    expect(nearestSurvivor({ ...graph, selectedId: "b" }, ["a", "b"], { nodes: [n("z"), n("m")], edges: [] })).toBe("m");
  });

  it("returns null when nothing survives or nothing was selected", () => {
    expect(nearestSurvivor({ ...chain, selectedId: "c" }, chain.nodes.map((node) => node.id), { nodes: [], edges: [] })).toBeNull();
    expect(nearestSurvivor({ ...chain, selectedId: null }, ["c"], without(["c"]))).toBeNull();
  });

  it("treats a node missing from the next graph as removed even if it was not listed", () => {
    expect(nearestSurvivor({ ...chain, selectedId: "c" }, [], without(["c"]))).toBe("b");
  });

  it("starts from both ends of a removed wire, source first", () => {
    const next = { nodes: chain.nodes, edges: chain.edges.filter((edge) => edge.id !== "bc") };
    expect(nearestSurvivor({ ...chain, selectedId: "bc" }, [], next)).toBe("b");
  });

  it("does not mutate its inputs", () => {
    const prev = { ...chain, selectedId: "c" };
    const before = JSON.stringify(prev);
    nearestSurvivor(prev, ["c"], without(["c"]));
    expect(JSON.stringify(prev)).toBe(before);
  });
});

describe("survivorMessage", () => {
  const graph = {
    nodes: [n("print", "Print labels"), n("score", "Shop contribution")],
    edges: [e("w", "print", "score")],
  };

  it("says what was removed and where focus went", () => {
    const next = { nodes: [n("score", "Shop contribution")] };
    expect(
      survivorMessage({ prev: { ...graph, selectedId: "print" }, removedIds: ["print"], survivorId: "score", next }),
    ).toBe("Print labels was removed; focus moved to Shop contribution");
  });

  it("adds the id when two cards share a title", () => {
    const prev = {
      nodes: [n("step-1", "Review"), n("step-2", "Review"), n("out", "Outcome")],
      edges: [],
      selectedId: "step-1",
    };
    const next = { nodes: [n("step-2", "Review"), n("out", "Outcome")] };
    expect(survivorMessage({ prev, removedIds: ["step-1"], survivorId: "step-2", next })).toBe(
      "Review (step-1) was removed; focus moved to Review",
    );
  });

  it("summarises several removals by the selected card", () => {
    const next = { nodes: [n("score", "Shop contribution")] };
    expect(
      survivorMessage({
        prev: { ...graph, selectedId: "print" },
        removedIds: ["print", "other", "third"],
        survivorId: "score",
        next,
      }),
    ).toBe("Print labels and 2 others were removed; focus moved to Shop contribution");
    expect(
      survivorMessage({ prev: { ...graph, selectedId: "print" }, removedIds: ["print", "other"], survivorId: "score", next }),
    ).toBe("Print labels and 1 other were removed; focus moved to Shop contribution");
  });

  it("says so when nothing is left, and names a removed wire", () => {
    expect(
      survivorMessage({ prev: { ...graph, selectedId: "print" }, removedIds: ["print"], survivorId: null, next: { nodes: [] } }),
    ).toBe("Print labels was removed; nothing is left to focus");
    expect(
      survivorMessage({
        prev: { ...graph, selectedId: "w" },
        removedIds: [],
        survivorId: "print",
        next: { nodes: graph.nodes },
      }),
    ).toBe("The wire from Print labels to Shop contribution was removed; focus moved to Print labels");
  });
});
describe("survivorMessage refresh wording", () => {
  it("says the saved graph no longer has the object", () => {
    const message = survivorMessage({
      prev: { ...chain, selectedId: "c" },
      removedIds: ["c"],
      survivorId: "b",
      next: without(["c"]),
      cause: "refresh",
    });
    expect(message).toBe("c is no longer in the saved graph; focus moved to b");
  });
});
