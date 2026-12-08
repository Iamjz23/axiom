import { describe, expect, it } from "vitest";
import { caseTrailOf, comparable, denominatorSentence } from "../../src/domain/caseTrail";
import { packById } from "../../src/domain/packs";

const pack = packById("ap-exception")!;

describe("the case trail a learner compares", () => {
  // Handbook 3, first 15 minutes: "A frozen prediction, visible denominator and a
  // side-by-side case comparison." The packs carried the cases and nothing read
  // them, so the comparison the handbook asks for had no surface.
  it("puts the ordinary case beside the exception", () => {
    const trail = caseTrailOf(pack.examples);
    expect(trail.ordinary).toBeTruthy();
    expect(trail.exception).toBeTruthy();
    expect(comparable(trail)).toBe(true);
    expect(trail.ordinary!.kind).toBe("ordinary");
    expect(trail.exception!.kind).toBe("exception");
  });

  it("never shows a held-out case, and says how many it is keeping back", () => {
    const examples = [
      ...pack.examples,
      { key: "held-1", kind: "held-out" as const, unit: "invoice exception", outcome: "held" },
    ];
    const trail = caseTrailOf(examples);
    // The AP pack already declares one held-out case; this adds a second.
    const declaredHeldOut = pack.examples.filter((example) => example.kind === "held-out").length;
    expect(trail.heldOut).toBe(declaredHeldOut + 1);
    expect(trail.denominator.heldOut).toBe(declaredHeldOut + 1);
    expect(trail.denominator.shown).toBe(examples.length - trail.heldOut);
    // The held-out case is counted, never displayed.
    expect(trail.ordinary?.key).not.toBe("held-1");
    expect(trail.exception?.key).not.toBe("held-1");
    expect(denominatorSentence(trail)).toContain("held out");
  });

  it("states the denominator rather than leaving it implied", () => {
    const sentence = denominatorSentence(caseTrailOf(pack.examples));
    expect(sentence).toMatch(/case\(s\) shown of \d+ declared/);
  });

  it("refuses to call a one-sided pack comparable, and says what is missing", () => {
    const trail = caseTrailOf([
      { key: "only", kind: "ordinary" as const, unit: "load", outcome: "accepted" },
    ]);
    expect(comparable(trail)).toBe(false);
    expect(trail.limits.join(" ")).toContain("no exception");
    expect(trail.limits.join(" ")).toContain("not a probability");
  });

  it("says what a pack with no cases at all cannot answer", () => {
    const trail = caseTrailOf(undefined);
    expect(trail.ordinary).toBeNull();
    expect(trail.exception).toBeNull();
    expect(trail.denominator.total).toBe(0);
    // No ordinary, no exception, and fewer than three samples: three reasons.
    expect(trail.limits.length).toBe(3);
    expect(trail.limits.join(" ")).toContain("no ordinary case");
  });
});
