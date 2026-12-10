// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useDerived } from "../../src/state/derived";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { projectGraph } from "../../src/domain/project";

describe("useDerived: memoised on the semantic digest", () => {
  it("matches an unmemoised projection of the same board", () => {
    const { result } = renderHook(() => useDerived(seedNodes, seedEdges, 6));
    expect(result.current.projection).toEqual(projectGraph(seedNodes, seedEdges, 6));
  });

  it("keeps the projection when a card is only dragged", () => {
    const { result, rerender } = renderHook(
      ({ nodes }) => useDerived(nodes, seedEdges, 6),
      { initialProps: { nodes: seedNodes } },
    );
    const before = result.current.projection;
    rerender({
      nodes: seedNodes.map((node, index) =>
        index === 0 ? { ...node, position: { x: node.position.x + 40, y: node.position.y + 8 } } : node,
      ),
    });
    expect(result.current.projection).toBe(before);
  });

  it("recomputes when a number that feeds the arithmetic changes", () => {
    const { result, rerender } = renderHook(
      ({ nodes }) => useDerived(nodes, seedEdges, 6),
      { initialProps: { nodes: seedNodes } },
    );
    const before = result.current.projection;
    rerender({
      nodes: seedNodes.map((node) =>
        node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: 9 * 60 } } : node,
      ),
    });
    expect(result.current.projection).not.toBe(before);
  });

  it("recomputes when the requested volume changes", () => {
    const { result, rerender } = renderHook(
      ({ units }) => useDerived(seedNodes, seedEdges, units),
      { initialProps: { units: 6 } },
    );
    const before = result.current.projection;
    rerender({ units: 8 });
    expect(result.current.projection).not.toBe(before);
  });
});
