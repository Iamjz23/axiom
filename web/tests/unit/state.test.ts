import { beforeEach, describe, expect, it } from "vitest";
import type { FieldLog } from "../../src/api/client";
import { applyPlan, planConnect, type RouteGraph } from "../../src/domain/routeEdit";
import { semanticCanonical } from "../../src/domain/semantic";
import { ROUTE_PRESETS, useBlueprint } from "../../src/state/blueprint";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardEdge, BoardNode } from "../../src/domain/types";

function applyChecked(graph: RouteGraph, result: ReturnType<typeof planConnect>): RouteGraph {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.message);
  return applyPlan(graph, result);
}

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

describe("inserting a split", () => {
  beforeEach(() => {
    useBlueprint.setState({
      nodes: seedNodes,
      edges: seedEdges,
      history: [],
      future: [],
      selectedId: "print",
      nextNodeNumber: 5,
      connectError: null,
    });
  });

  it("completes both arms and undoes them in one command", () => {
    const splitId = useBlueprint.getState().addDecision();
    expect(splitId).toBeTruthy();
    const after = useBlueprint.getState();
    const split = after.nodes.find((node) => node.id === splitId);
    expect(split?.data.family).toBe("decision");
    expect(split?.data.standardCases).toBe(6);
    expect(split?.data.exceptionCases).toBe(0);
    const arms = after.edges
      .filter((edge) => edge.source === splitId && edge.relation === "flows_to")
      .map((edge) => [edge.sourceHandle, edge.target] as const)
      .sort();
    expect(arms.map(([port]) => port)).toEqual(["exception_out", "standard_out"]);
    // The selected step is the standard arm; only the exception arm is new, so
    // the step's work is charged once per case.
    expect(arms.find(([port]) => port === "standard_out")?.[1]).toBe("print");
    const exceptionStep = after.nodes.find((node) => node.id.startsWith("step-"));
    expect(exceptionStep).toBeTruthy();
    for (const stepId of ["print", exceptionStep!.id]) {
      expect(
        after.edges.some(
          (edge) => edge.source === stepId && edge.target === "score" && edge.relation === "flows_to",
        ),
      ).toBe(true);
    }
    expect(after.history).toHaveLength(1);
    useBlueprint.getState().undo();
    const undone = useBlueprint.getState();
    expect(undone.nodes.some((node) => node.data.family === "decision")).toBe(false);
    expect(undone.edges).toHaveLength(seedEdges.length);
  });

  it("refuses a second split in the same week", () => {
    useBlueprint.getState().addDecision();
    const again = useBlueprint.getState().addDecision();
    expect(again).toBeNull();
    expect(useBlueprint.getState().connectError).toContain("one split per week");
  });

  it("makes the inserted arms exactly the wires a manual gesture makes", () => {
    const preview = useBlueprint.getState().previewInsert("flow-demand-print", "split");
    expect(preview.plan).not.toBeNull();
    if (!preview.plan) return;
    const plan = preview.plan;
    const split = plan.addNodes.find((node) => node.data.family === "decision")!;
    const exception = plan.addNodes.find((node) => node.data.family === "process")!;
    const inserted = applyPlan({ nodes: seedNodes, edges: seedEdges }, plan);

    // The same four wires made one at a time through planConnect, as the form or
    // a click-click gesture would. If the insertion appends any edge those
    // gestures refuse, the canonical graphs differ and this fails.
    let manual: RouteGraph = {
      nodes: [...seedNodes, ...plan.addNodes],
      edges: seedEdges.filter((edge) => edge.id !== "flow-demand-print"),
    };
    manual = applyChecked(
      manual,
      planConnect(manual, "demand", "volume_out", split.id, "volume_in", "flows_to"),
    );
    manual = applyChecked(
      manual,
      planConnect(manual, split.id, "standard_out", "print", "volume_in", "flows_to"),
    );
    manual = applyChecked(
      manual,
      planConnect(manual, split.id, "exception_out", exception.id, "volume_in", "flows_to"),
    );
    manual = applyChecked(
      manual,
      planConnect(manual, exception.id, "volume_out", "score", "volume_in", "flows_to"),
    );
    manual = applyChecked(
      manual,
      planConnect(manual, "operator-pool", "resource_out", exception.id, "resource_in", "uses_resource"),
    );
    expect(semanticCanonical(inserted.nodes, inserted.edges)).toBe(
      semanticCanonical(manual.nodes, manual.edges),
    );
  });

  it("aborts with the connection contract's refusal when an arm cannot be wired", () => {
    const pack: BoardNode = {
      id: "pack",
      type: "card",
      position: { x: 0, y: 0 },
      data: {
        family: "process",
        title: "Pack",
        resourceId: "operator",
        batchSize: 1,
        activeSeconds: 60,
        setupSeconds: 0,
      },
    };
    const extra: BoardNode = {
      id: "extra",
      type: "card",
      position: { x: 0, y: 120 },
      data: {
        family: "process",
        title: "Extra",
        resourceId: "operator",
        batchSize: 1,
        activeSeconds: 30,
        setupSeconds: 0,
      },
    };
    const nodes = [...seedNodes, pack, extra];
    const edges: BoardEdge[] = [
      ...seedEdges.map((edge) =>
        edge.id === "flow-print-score" ? { ...edge, target: "pack" } : edge,
      ),
      {
        id: "flow-extra-pack",
        source: "extra",
        target: "pack",
        sourceHandle: "volume_out",
        targetHandle: "volume_in",
        relation: "flows_to",
      },
      {
        id: "flow-pack-score",
        source: "pack",
        target: "score",
        sourceHandle: "volume_out",
        targetHandle: "volume_in",
        relation: "flows_to",
      },
    ];
    useBlueprint.setState({
      nodes,
      edges,
      history: [],
      future: [],
      selectedId: "print",
      nextNodeNumber: 9,
      connectError: null,
    });

    const id = useBlueprint.getState().addDecision();
    expect(id).toBeNull();
    // The same named refusal a manual connection would announce, not a silent
    // append of the edge the validator refuses.
    expect(useBlueprint.getState().connectError).toContain("already receives volume");
    expect(useBlueprint.getState().connectError).toContain("A step takes one incoming wire");
    expect(useBlueprint.getState().nodes.some((node) => node.data.family === "decision")).toBe(false);
    expect(useBlueprint.getState().edges).toHaveLength(edges.length);
  });
});

describe("W5a route gestures", () => {
  const card = (id: string, data: Record<string, unknown>) => ({
    id,
    type: "card" as const,
    position: { x: 0, y: 0 },
    data: { family: "process", title: id, ...data },
  });

  beforeEach(() => {
    const nodes = [
      ...seedNodes,
      {
        id: "split",
        type: "card" as const,
        position: { x: 0, y: 0 },
        data: { family: "decision" as const, title: "Triage", standardCases: 4, exceptionCases: 2 },
      },
      card("std", { title: "Standard" }),
      card("exc", { title: "Exception" }),
    ];
    const edges = seedEdges.filter((edge) => edge.id !== "flow-demand-print" && edge.id !== "flow-print-score");
    edges.push(
      {
        id: "flow-demand-split",
        source: "demand",
        target: "split",
        sourceHandle: "volume_out",
        targetHandle: "volume_in",
        relation: "flows_to",
      },
      {
        id: "flow-split-std",
        source: "split",
        target: "std",
        sourceHandle: "standard_out",
        targetHandle: "volume_in",
        relation: "flows_to",
      },
    );
    useBlueprint.setState({
      nodes: nodes as never,
      edges: edges as never,
      history: [],
      future: [],
      selectedId: null,
      nextNodeNumber: 9,
      connectError: null,
      requestedUnits: 6,
    });
  });

  it("forwards an explicitly chosen split arm and records one undo entry", () => {
    const connected = useBlueprint
      .getState()
      .connect("split", "exc", "flows_to", undefined, "exception_out", "volume_in");
    expect(connected).toBe(true);
    const edge = useBlueprint
      .getState()
      .edges.find((candidate) => candidate.source === "split" && candidate.target === "exc");
    expect(edge?.sourceHandle).toBe("exception_out");
    expect(useBlueprint.getState().history).toHaveLength(1);
    useBlueprint.getState().undo();
    expect(useBlueprint.getState().edges.some((candidate) => candidate.target === "exc")).toBe(false);
  });

  it("inserts a process in one plan, replacing the wire in one undo", () => {
    useBlueprint.setState({
      nodes: seedNodes,
      edges: seedEdges,
      history: [],
      future: [],
      selectedId: null,
      nextNodeNumber: 9,
      connectError: null,
    });
    const id = useBlueprint.getState().insertProcess("flow-demand-print");
    expect(id).toBe("step-9");
    const after = useBlueprint.getState();
    expect(after.edges.some((edge) => edge.id === "flow-demand-print")).toBe(false);
    expect(
      after.edges.filter(
        (edge) => edge.relation === "flows_to" && (edge.source === id || edge.target === id),
      ),
    ).toHaveLength(2);
    expect(after.history).toHaveLength(1);
    useBlueprint.getState().undo();
    const undone = useBlueprint.getState();
    expect(undone.nodes.some((node) => node.id === id)).toBe(false);
    expect(undone.edges.some((edge) => edge.id === "flow-demand-print")).toBe(true);
  });
});
