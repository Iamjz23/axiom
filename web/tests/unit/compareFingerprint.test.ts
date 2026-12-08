import { describe, expect, it } from "vitest";
import {
  comparisonInputsFingerprint,
  stableStringify,
  verdictFingerprint,
} from "../../src/domain/compare";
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
/**
 * Handbook 9 item 5: "A revised price or permission invalidates the relevant
 * conclusion." Permission lives on sources and observations, not inside the
 * graph, so a graph-only digest let a Ready verdict survive the withdrawal of
 * the evidence it rested on.
 */
describe("verdict fingerprint and permissions", () => {
  it("changes when a source's scope is withdrawn", () => {
    const before = verdictFingerprint(seedNodes, seedEdges, {
      sources: [{ id: "src-1", share_scope: "shareable", version: 1 }],
      logs: [],
    });
    const after = verdictFingerprint(seedNodes, seedEdges, {
      sources: [{ id: "src-1", share_scope: "private", version: 1 }],
      logs: [],
    });
    expect(after).not.toBe(before);
  });

  it("changes when an observation is withdrawn or a new version lands", () => {
    // Only a restricted record can bound a verdict, so the cases that matter are
    // its withdrawal and a new version of it.
    const base = verdictFingerprint(seedNodes, seedEdges, {
      sources: [{ id: "src-1", share_scope: "private", version: 1 }],
      logs: [{ id: "log-1", share_scope: "private" }],
    });
    expect(
      verdictFingerprint(seedNodes, seedEdges, {
        sources: [{ id: "src-1", share_scope: "private", version: 2 }],
        logs: [{ id: "log-1", share_scope: "private" }],
      }),
    ).not.toBe(base);
    expect(
      verdictFingerprint(seedNodes, seedEdges, {
        sources: [{ id: "src-1", share_scope: "private", version: 1 }],
        logs: [],
      }),
    ).not.toBe(base);
  });

  it("is stable for the same inputs and still tracks the graph", () => {
    const same = { sources: [{ id: "src-1", share_scope: "private", version: 1 }], logs: [] };
    expect(verdictFingerprint(seedNodes, seedEdges, same)).toBe(
      verdictFingerprint(seedNodes, seedEdges, same),
    );
    const edited = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: 900 } } : node,
    ) as BoardNode[];
    expect(verdictFingerprint(edited, seedEdges, same)).not.toBe(
      verdictFingerprint(seedNodes, seedEdges, same),
    );
  });
  it("does not stale a verdict because an unrelated shareable note was added", () => {
    // Withdrawing a permission must stale a verdict; adding a note that changes
    // nothing about the evidence behind it must not.
    const base = verdictFingerprint(seedNodes, seedEdges, {
      sources: [{ id: "src-1", share_scope: "private", version: 1 }],
      logs: [],
    });
    const withExtraShareable = verdictFingerprint(seedNodes, seedEdges, {
      sources: [
        { id: "src-1", share_scope: "private", version: 1 },
        { id: "src-2", share_scope: "shareable", version: 1 },
      ],
      logs: [],
    });
    expect(withExtraShareable).toBe(base);
  });

  it("still stales when a shareable note is withdrawn", () => {
    const before = verdictFingerprint(seedNodes, seedEdges, {
      sources: [{ id: "src-2", share_scope: "shareable", version: 1 }],
      logs: [],
    });
    const after = verdictFingerprint(seedNodes, seedEdges, {
      sources: [{ id: "src-2", share_scope: "private", version: 1 }],
      logs: [],
    });
    expect(after).not.toBe(before);
  });
});
