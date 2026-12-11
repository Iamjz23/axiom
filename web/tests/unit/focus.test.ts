import { describe, expect, it } from "vitest";
import { neighborIds } from "../../src/domain/focus";
import { seedEdges } from "../../src/domain/seed";

describe("one-hop focus", () => {
  it("keeps the selected card and every card directly wired to it", () => {
    const visible = neighborIds(seedEdges, "print");
    expect(visible).not.toBeNull();
    expect([...(visible ?? [])].sort()).toEqual([
      "challenge",
      "demand",
      "operator-pool",
      "print",
      "proof-evidence",
      "score",
    ]);
  });

  it("leaves distant cards out for a demand selection", () => {
    const visible = neighborIds(seedEdges, "demand");
    expect(visible?.has("print")).toBe(true);
    expect(visible?.has("score")).toBe(false);
  });

  it("has no opinion when nothing is selected", () => {
    expect(neighborIds(seedEdges, null)).toBeNull();
  });
});
