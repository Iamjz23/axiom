import { beforeEach, describe, expect, it } from "vitest";
import type { FieldLog } from "../../src/api/client";
import { ROUTE_PRESETS, useBlueprint } from "../../src/state/blueprint";
import { seedEdges, seedNodes } from "../../src/domain/seed";

describe("blueprint input state", () => {
  beforeEach(() => {
    useBlueprint.setState({
      route: "individual",
      requestedUnits: 6,
      nodes: seedNodes,
      edges: seedEdges,
      selectedId: null,
      predictOpen: false,
      prediction: null,
    });
  });

  it("switches the same process card between the two route presets", () => {
    useBlueprint.getState().setRoute("pooled");
    const print = useBlueprint.getState().nodes.find((node) => node.id === "print");
    expect(print?.data.batchSize).toBe(10);
    expect(print?.data.activeSeconds).toBe(480);
    expect(print?.data.setupSeconds).toBe(960);
    expect(print?.data.unitCents).toBe(2100);

    useBlueprint.getState().setRoute("individual");
    const back = useBlueprint.getState().nodes.find((node) => node.id === "print");
    expect(back?.data.batchSize).toBe(1);
    expect(back?.data.activeSeconds).toBe(720);
  });

  it("keeps the demand card's requested units in step with the slider", () => {
    useBlueprint.getState().setRequestedUnits(10);
    expect(useBlueprint.getState().requestedUnits).toBe(10);
    const demand = useBlueprint.getState().nodes.find((node) => node.id === "demand");
    expect(demand?.data.requestedUnits).toBe(10);
  });

  it("clamps negative and fractional input at the boundary", () => {
    useBlueprint.getState().setRequestedUnits(-4);
    expect(useBlueprint.getState().requestedUnits).toBe(0);
    useBlueprint.getState().setRequestedUnits(3.9);
    expect(useBlueprint.getState().requestedUnits).toBe(3);
  });

  it("exposes route presets that name every changing field", () => {
    expect(Object.keys(ROUTE_PRESETS.pooled).sort()).toEqual([
      "activeSeconds",
      "batchSize",
      "setupCents",
      "setupSeconds",
      "title",
      "unitCents",
    ]);
  });

  it("applies a requested-volume log to the live engine value", () => {
    const log = {
      id: "log-1",
      branch_id: "branch",
      branch_rev: 0,
      node_id: "demand",
      input_key: "requestedUnits",
      source_id: null,
      observed_at: "2026-12-01",
      contact_role: null,
      question_id: null,
      source_type: "synthetic",
      sample_scope: "one case",
      observation: "Eight requests arrived.",
      value_text: "8",
      unit: "orders",
      numerator: null,
      denominator: null,
      verdict: "supported",
      share_scope: "private",
    } satisfies FieldLog;
    useBlueprint.getState().applyLogInput(log);
    expect(useBlueprint.getState().requestedUnits).toBe(8);
    const demand = useBlueprint.getState().nodes.find((node) => node.id === "demand");
    expect(demand?.data.requestedUnits).toBe(8);
  });
});
