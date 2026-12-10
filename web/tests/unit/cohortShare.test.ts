import { describe, expect, it } from "vitest";
import { packById } from "../../src/domain/packs";
import { validatePack } from "../../src/domain/packs/manifest";
import {
  assumedShare,
  assumedShareLine,
  observedMix,
  observedMixLine,
} from "../../src/domain/cohortShare";

/**
 * D-32: "about 20%" is an assumption with a small-cohort integer count. The
 * display must show the neighbouring whole counts and cannot read like a mix
 * counted from the register. The AP pack carries the optional manual fallback.
 */
describe("small-cohort shares", () => {
  it("shows the neighbouring integer counts beside the assumed ratio", () => {
    const share = assumedShare({
      label: "Duplicate-flag share",
      numerator: 4,
      denominator: 20,
      observedIn: "the exception register (illustrative rows)",
      detail: "The numerator and denominator are an assumption for a small cohort.",
    });
    expect(share.basis).toBe("assumption");
    expect(share.percent).toBe(20);
    expect(share.neighbouring).toEqual([
      { numerator: 3, denominator: 20, percent: 15 },
      { numerator: 5, denominator: 20, percent: 25 },
    ]);
    const line = assumedShareLine(share, "invoice exceptions");
    expect(line).toContain("assumed 4 of 20 invoice exceptions (about 20%)");
    expect(line).toContain("3 of 20 invoice exceptions (about 15%)");
    expect(line).toContain("5 of 20 invoice exceptions (about 25%)");
    expect(line).toContain("not an observed mix");
    // The small-cohort display never claims to be a counted mix.
    expect(line).not.toContain("Observed on this register");
  });

  it("counts an observed mix from rows and says it is not a population", () => {
    const mix = observedMix(
      [
        { duplicateCandidate: true },
        { duplicateCandidate: false },
        { duplicateCandidate: true },
        { duplicateCandidate: false },
      ],
      "duplicate candidates",
    )!;
    expect(mix.basis).toBe("observed");
    expect(mix.numerator).toBe(2);
    expect(mix.denominator).toBe(4);
    expect(mix.percent).toBe(50);
    const line = observedMixLine(mix);
    expect(line).toContain("Observed on this register: 2 of 4");
    expect(line).toContain("not a population");
    expect(observedMix([], "duplicate candidates")).toBeNull();
  });

  it("keeps an edge count from inventing a neighbour outside the cohort", () => {
    const none = assumedShare({ label: "None", numerator: 0, denominator: 20 });
    expect(none.neighbouring.map((count) => count.numerator)).toEqual([1]);
    const all = assumedShare({ label: "All", numerator: 20, denominator: 20 });
    expect(all.neighbouring.map((count) => count.numerator)).toEqual([19]);
  });

  it("carries the AP pack's optional manual fallback and 4-of-20 assumption", () => {
    const pack = packById("ap-exception")!;
    expect(validatePack(pack).ok).toBe(true);
    expect(pack.manualFallback).toMatchObject({
      nodeId: "release",
      owner: "AP reviewer",
      seconds: 120,
    });
    expect(pack.manualFallback?.detail).toContain("machine never releases on its own");
    expect(pack.assumedShares).toHaveLength(1);
    expect(pack.assumedShares?.[0]).toMatchObject({ numerator: 4, denominator: 20 });
    expect(pack.assumedShares?.[0].observedIn).toContain("register");
    // The routed pack extends the same case with its own ten-case count.
    const routed = packById("ap-routed")!;
    expect(validatePack(routed).ok).toBe(true);
    expect(routed.manualFallback?.nodeId).toBe("apr-exception");
    expect(routed.assumedShares?.[0]).toMatchObject({ numerator: 2, denominator: 10 });
  });

  it("refuses a share without a denominator or with a numerator above it", () => {
    const pack = packById("ap-exception")!;
    const broken = {
      ...pack,
      assumedShares: [{ ...pack.assumedShares![0], numerator: 21 }],
    };
    const report = validatePack(broken);
    expect(report.ok).toBe(false);
    expect(report.errors.join(" ")).toContain("whole numerator");
    const noDenominator = {
      ...pack,
      assumedShares: [{ ...pack.assumedShares![0], denominator: 0 }],
    };
    expect(validatePack(noDenominator).ok).toBe(false);
    const missingCard = {
      ...pack,
      manualFallback: { ...pack.manualFallback!, nodeId: "not-a-card" },
    };
    expect(validatePack(missingCard).errors.join(" ")).toContain("name a card in the pack");
  });
});
