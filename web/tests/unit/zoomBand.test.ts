import { describe, expect, it } from "vitest";
import { nextBand, type ZoomBand } from "../../src/domain/zoomBand";

describe("scale bands, independent of board layout", () => {
  it("changes at the initial cutoffs, then resists jitter", () => {
    expect([0.559,0.56,0.839,0.84].map(z=>nextBand(null,z))).toEqual(["overview","middle","middle","detail"]);
    let previous: ZoomBand|null = null;
    expect([0.55,0.57,0.59,0.60,0.55,0.51].map(z=>previous=nextBand(previous,z)))
      .toEqual(["overview","overview","overview","middle","middle","overview"]);
  });
  it("uses half-open edges and crosses two bands on a large jump", () => {
    expect([0.599,0.60,0.88,2].map(z=>nextBand("overview",z))).toEqual(["overview","middle","detail","detail"]);
    expect([0.519,0.52,0.879,0.88].map(z=>nextBand("middle",z))).toEqual(["overview","middle","middle","detail"]);
    expect([0.2,0.52,0.799,0.80].map(z=>nextBand("detail",z))).toEqual(["overview","middle","middle","detail"]);
  });
  it("ignores nonfinite or nonpositive transforms", () => {
    for(const previous of [null,"overview","middle","detail"] as const)
      for(const zoom of [NaN,Infinity,-Infinity,0,-0.01])
        expect(nextBand(previous,zoom)).toBe(previous);
  });
});
