import { describe, expect, it } from "vitest";
import { simulateRouted, type RoutedSpec } from "../../src/engine/routed.mjs";
import { simulate, type Scenario } from "../../src/engine/simulate.mjs";
import { projectGraph } from "../../src/domain/project";
import { fromGraphPayload } from "../../src/domain/snapshot";
import type { DomainKpi } from "../../src/domain/studio";
import { studioTemplate } from "../../src/domain/studioTemplates";
import { hudTelemetry, primaryPool } from "../../src/domain/telemetry";

function routed(changes: Partial<RoutedSpec> = {}) {
  const spec: RoutedSpec = {
    currency: "CAD", requestedUnits: 10, unitPriceCents: null, fixedWeeklyCents: 0,
    variableCentsPerUnit: 0, cases: { standard: 8, exception: 2 },
    pools: [{ id: "clerk", availableSeconds: 1200 }, { id: "review", availableSeconds: 1140 }],
    intake: { poolId: "clerk", seconds: 60 },
    arms: {
      standard: [{ id: "matched", poolId: "review", seconds: 60 }],
      exception: [{ id: "exception", poolId: "review", seconds: 360 }],
    },
    ...changes,
  };
  return {
    routed: { spec }, routedRun: { result: simulateRouted(spec) },
    projection: { result: null, scenario: null },
  };
}

function serial(seconds: number | null, available: number | null, reworkBps = 0, changes: Partial<Scenario> = {}) {
  const scenario: Scenario = {
    currency: "CAD", requestedUnits: 1, unitPriceCents: 100, fixedWeeklyCents: 0,
    resources: [{ id: "team", availableSeconds: available }], gates: [],
    steps: [{
      id: "step", resourceId: "team", batchSize: 1, activeSeconds: seconds, setupSeconds: 0,
      rateCentsPerHour: 0, unitCents: 0, repeatCents: 0, setupCents: 0, reworkBps,
    }],
    ...changes,
  };
  return { routed: null, routedRun: null, projection: { scenario, result: simulate(scenario) } };
}

function kpi(binding: DomainKpi["binding"], unit: DomainKpi["unit"], pool_id?: string): DomainKpi {
  return { binding, unit, pool_id, label: binding, why_it_matters: "Training example" };
}

const price = kpi("revenue_cents", "currency");
const margin = kpi("contribution_cents", "currency");
const backlog = kpi("deferred_cases", "cases");
const exceptions = kpi("exception_cases", "cases");

describe("Studio HUD: universal load", () => {
  it("selects the biggest jam even when the first pool is blocked and minute rounding hides the difference", () => {
    const board = routed({ pools: [{ id: "clerk", availableSeconds: 599 }, { id: "review", availableSeconds: 1197 }] });
    expect(primaryPool(board)).toMatchObject({ id: "review", load: "100.25%", state: "Blocked" });
  });

  it.each([
    [84, 100, "84%", "Clear"], [85, 100, "85%", "Warning"], [100, 100, "100%", "At capacity"],
    [101, 100, "101%", "Blocked"], [99_999, 100_000, "<100%", "Warning"],
    [84_999, 100_000, "<85%", "Clear"], [1, 0, "No capacity", "Blocked"],
    [1, null, "Unknown", "Unknown"], [null, 100, "Unknown", "Unknown"],
  ] as const)("does not round %s / %s across a threshold", (work, capacity, load, state) => {
    expect(primaryPool(serial(work, capacity))).toMatchObject({ load, state });
  });

  it("uses ticks, not rounded minutes, and keeps the feasible workload separate", () => {
    const board = serial(1, 1, 1);
    const view = hudTelemetry(board, [kpi("pool_demand_seconds", "seconds", "team"), kpi("pool_used_seconds", "seconds", "team")]);
    expect(view.bottleneck).toMatchObject({ load: "100.01%", state: "Blocked" });
    expect(view.outcomes.map((item) => item.value)).toEqual(["1.0001 s", "0 s"]);
  });
});

describe("Studio HUD: outcomes", () => {
  it("reports 8 served, 2 held, 480 s occupied against 1200 s demand without inventing a price", () => {
    const board = routed({ hold: { gateId: "approval", placement: "before_exception" },
      gates: [{ id: "approval", state: "unknown" }] });
    const view = hudTelemetry(board, [exceptions, margin]);
    expect(view.flow).toMatchObject({ served: "8", held: "2" });
    expect(view.bottleneck).toMatchObject({ id: "review", load: "105.26%" });
    expect(view.outcomes.map((item) => item.value)).toEqual(["2 cases", "Needs Price Anchor"]);
    const time = hudTelemetry(board, [kpi("pool_demand_seconds", "seconds", "review"), kpi("pool_used_seconds", "seconds", "review")]);
    expect(time.outcomes.map((item) => item.value)).toEqual(["1,200 s", "480 s"]);
  });

  it("keeps gate refusals separate from holds and deferrals", () => {
    const board = routed({ hold: { gateId: "approval", placement: "before_exception" },
      gates: [{ id: "approval", state: "fail" }] });
    const view = hudTelemetry(board, [kpi("held_cases", "cases"), backlog]);
    expect(view.flow).toMatchObject({ served: "8", held: "0", note: "2 rejected" });
    expect(view.outcomes.map((item) => item.value)).toEqual(["0 cases", "0 cases"]);
  });

  it("shows a real range of completions instead of claiming zero with unknown capacity", () => {
    const board = routed({ pools: [{ id: "clerk", availableSeconds: 1200 }, { id: "review", availableSeconds: null }] });
    const view = hudTelemetry(board, [kpi("released_cases", "cases"), kpi("pool_used_seconds", "seconds", "review")]);
    expect(view.flow.served).toBe("0–10");
    expect(view.outcomes.map((item) => item.value)).toEqual(["0–10 cases", "Unknown"]);
    expect(view.bottleneck).toMatchObject({ id: "review", state: "Unknown" });
  });

  it("resolves client-pitch template backlog from feasible units, not a phantom gate hold", () => {
    const template = studioTemplate({ template: "service", lens: "client_pitch", prompt: "" });
    const { nodes, edges, requestedUnits } = fromGraphPayload(template.graph);
    const projection = projectGraph(nodes, edges, requestedUnits);
    const view = hudTelemetry({ routed: null, routedRun: null, projection }, template.domain_kpis);
    // 160 requested; each requires 276 + 712.8 seconds, only 145 fit into 144,000 seconds.
    expect(view.flow.served).toBe("145");
    expect(view.outcomes[0].value).toBe("15 cases");
    const failed = serial(1, 10, 0, { gates: [{ id: "approval", state: "fail" }] });
    expect(hudTelemetry(failed, [backlog, exceptions]).outcomes.map((item) => item.value)).toEqual(["Unknown", "Unknown"]);
  });

  it("never takes money from infeasible requests, rounds away cents or treats missing cost as zero", () => {
    const board = serial(1, 3, 0, { requestedUnits: 4, unitPriceCents: 9007199254740991, fixedWeeklyCents: null });
    const view = hudTelemetry(board, [price, margin]);
    expect(view.outcomes.map((item) => item.value)).toEqual(["CAD 270,215,977,642,229.73", "Unknown"]);
    expect(hudTelemetry(serial(1, 3, 0, { unitPriceCents: 0 }), [price, margin]).outcomes[0].value).toBe("CAD 0");
  });

  it("refuses bad bindings, wrong units, missing pools and a broken split with a usable serial projection", () => {
    const board = serial(2, 5);
    const broken = { ...board, routed: { spec: null } };
    const unsupported = kpi("2 + 2" as DomainKpi["binding"], "currency");
    for (const view of [
      hudTelemetry(board, [kpi("pool_used_seconds", "seconds", "other"), kpi("revenue_cents", "cases")]),
      hudTelemetry(board, [unsupported, kpi("revenue_cents", "currency", "team")]),
      hudTelemetry(broken, [price, margin]),
    ]) expect(view.outcomes.map((item) => item.value)).toEqual(["Unknown", "Unknown"]);
    expect(primaryPool(broken)).toBeNull();
  });
});
