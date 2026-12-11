import { describe, expect, it } from "vitest";
import { assistWithReview } from "../../src/domain/presets";
import { seedEdges, seedNodes } from "../../src/domain/seed";

describe("assist-with-review preset", () => {
  const preset = assistWithReview(seedNodes, seedEdges, 1);

  it("inserts a machine step and a human review before the existing route", () => {
    const processes = preset.nodes.filter((node) => node.data.family === "process");
    const titles = processes.map((node) => node.data.title);
    expect(titles).toHaveLength(3);
    expect(titles).toEqual(
      expect.arrayContaining(["Machine extraction", "Human review", "Print labels"]),
    );
    const machine = processes.find((node) => node.data.title === "Machine extraction")!;
    expect(machine.data.resourceId).toBe("machine");
    expect(machine.data.reworkBps).toBe(2500);
    expect(machine.data.unitCents).toBe(25);
    const review = processes.find((node) => node.data.title === "Human review")!;
    expect(review.data.resourceId).toBe("operator");
    expect(review.data.owner).toBe("Reviewer");
    expect(review.data.gates?.[0].id).toBe("authorized_reviewer");
  });

  it("wires one serial route and two resource pools", () => {
    const flows = preset.edges
      .filter((edge) => edge.relation === "flows_to")
      .map((edge) => `${edge.source}->${edge.target}`);
    expect(flows).toEqual([
      "demand->step-2",
      "step-2->step-3",
      "step-3->print",
      "print->score",
    ]);
    const resources = preset.edges.filter((edge) => edge.relation === "uses_resource");
    expect(
      resources.some((edge) => edge.source === "machine-pool-1" && edge.target === "step-2"),
    ).toBe(true);
    expect(
      resources.some((edge) => edge.source === "operator-pool" && edge.target === "step-3"),
    ).toBe(true);
    expect(preset.nodes.some((node) => node.data.title === "Machine minutes")).toBe(true);
  });

  it("does not mutate the graph it is handed", () => {
    const before = JSON.stringify({ nodes: seedNodes, edges: seedEdges });
    assistWithReview(seedNodes, seedEdges, 1);
    expect(JSON.stringify({ nodes: seedNodes, edges: seedEdges })).toBe(before);
  });

  it("keeps every later process on the serial route", () => {
    const print = seedNodes.find((node) => node.id === "print")!;
    const second = {
      ...print,
      id: "second",
      data: { ...print.data, title: "Second step" },
    };
    const nodes = [...seedNodes, second];
    const edges = [
      ...seedEdges.filter((edge) => edge.id !== "flow-print-score"),
      {
        id: "flow-print-second",
        source: "print",
        target: "second",
        sourceHandle: "volume_out",
        targetHandle: "volume_in",
        relation: "flows_to" as const,
      },
      {
        id: "flow-second-score",
        source: "second",
        target: "score",
        sourceHandle: "volume_out",
        targetHandle: "volume_in",
        relation: "flows_to" as const,
      },
    ];
    const multi = assistWithReview(nodes, edges, 1);
    const flows = multi.edges
      .filter((edge) => edge.relation === "flows_to")
      .map((edge) => `${edge.source}->${edge.target}`);
    expect(flows).toContain("print->second");
    expect(flows).toContain("second->score");
    expect(flows).toContain("step-3->print");
    const processIds = multi.nodes
      .filter((node) => node.data.family === "process")
      .map((node) => node.id);
    expect(processIds).toContain("second");
  });
});
