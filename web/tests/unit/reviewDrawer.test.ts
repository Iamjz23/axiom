import { describe, expect, it } from "vitest";
import {
  compareDefinitions,
  destinationLine,
  withdrawalProblem,
  type DrawerDefinition,
} from "../../src/domain/reviewDrawer";

const base: DrawerDefinition = {
  id: "d1",
  definition_key: "handling",
  version: 1,
  kind: "handling_time",
  unit: "minutes",
  direction: "lower_is_better",
  eligible_population: "Exceptions released in the week",
  aggregation: "mean",
  inclusion: "Released cases",
  exclusion: "Escalated cases",
  time_window: "Calendar week",
  missing_data: "exclude_and_report",
};

describe("review drawer", () => {
  it("compares two definition versions field by field", () => {
    const next = { ...base, id: "d2", version: 2, inclusion: "Released and reopened cases", aggregation: "median" };
    const changes = compareDefinitions(base, next);
    expect(changes.map((change) => change.field)).toEqual(["aggregation", "inclusion"]);
    expect(changes[1]).toMatchObject({
      label: "Inclusion",
      before: "Released cases",
      after: "Released and reopened cases",
    });
    // The version number and id are identity, not a change of meaning.
    expect(compareDefinitions(base, { ...base, id: "d3", version: 3 })).toEqual([]);
  });

  it("says per destination whether the item is carried and why not", () => {
    expect(destinationLine("print", { permitted: true, reason: "permitted" })).toBe("Print: carried");
    expect(destinationLine("provider", { permitted: false, reason: "withdrawn" })).toBe(
      "Provider: withheld, withdrawn",
    );
  });

  it("will not withdraw without a name and a reason", () => {
    expect(withdrawalProblem("", "Ana")).toMatch(/why/);
    expect(withdrawalProblem("buyer asked", " ")).toMatch(/who/);
    expect(withdrawalProblem("buyer asked", "Ana")).toBeNull();
  });
});
