import { describe, expect, it } from "vitest";
import { comparisonInputsFingerprint, stableStringify } from "../../src/domain/compare";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { fromGraphPayload, toGraphPayload } from "../../src/domain/snapshot";
import type { BoardNode } from "../../src/domain/types";

/**
 * A verdict is stored inside the branch it judges, so writing it changes the
 * branch. The fingerprint therefore covers the comparison inputs only: a derived
 * record must not invalidate its own result, and a real input must.
 */
describe("comparison input fingerprint", () => {
  it("ignores the records derived from the comparison", () => {
    const plain = comparisonInputsFingerprint(seedNodes, seedEdges);
    const withRecords = comparisonInputsFingerprint(
      seedNodes.map((node) =>
        node.id === "score"
          ? {
              ...node,
              data: {
                ...node.data,
                candidates: [{ id: "cand-1", mechanism: "x" }],
                pilotOffer: { feeCents: 6000 },
              },
            }
          : node,
      ) as BoardNode[],
      seedEdges,
    );
    expect(withRecords).toBe(plain);
  });

  it("survives the save round trip that reorders object keys", () => {
    // The API returns the same graph with its keys in the model's order.
    const reordered = JSON.parse(JSON.stringify(toGraphPayload(seedNodes, seedEdges))) as ReturnType<
      typeof toGraphPayload
    >;
    for (const node of reordered.nodes) {
      node.data = Object.fromEntries(
        Object.entries(node.data as Record<string, unknown>).reverse(),
      ) as typeof node.data;
    }
    const back = fromGraphPayload(reordered);
    expect(comparisonInputsFingerprint(back.nodes, back.edges)).toBe(
      comparisonInputsFingerprint(seedNodes, seedEdges),
    );
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it("changes when a compared input changes", () => {
    const plain = comparisonInputsFingerprint(seedNodes, seedEdges);
    const edited = comparisonInputsFingerprint(
      seedNodes.map((node) =>
        node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: 600 } } : node,
      ),
      seedEdges,
    );
    expect(edited).not.toBe(plain);
  });
});
