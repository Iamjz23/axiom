import { describe, expect, it } from "vitest";
import { preregisteredOnUnverified, runStatusLabel } from "../../src/domain/trialAmendments";

describe("the trial's compared run (R5-10)", () => {
  it("names each verification status in plain words", () => {
    expect(runStatusLabel("verified")).toBe("replay-verified");
    expect(runStatusLabel("historical_unverified")).toBe("not replay-verified");
    expect(runStatusLabel("mismatch")).toMatch(/disagrees/i);
    expect(runStatusLabel(null)).toBe("run status unknown");
    expect(runStatusLabel(undefined)).toBe("run status unknown");
  });

  it("warns differently when the replay disagrees than when none ran", () => {
    expect(preregisteredOnUnverified("historical_unverified")).toMatch(/not replay-verified/);
    expect(preregisteredOnUnverified("mismatch")).toMatch(/disagrees/);
  });
});
