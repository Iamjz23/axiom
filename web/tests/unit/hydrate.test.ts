import { describe, expect, it } from "vitest";
import { hydrateDraft } from "../../src/domain/hydrate";
import { seedEdges, seedNodes } from "../../src/domain/seed";

const payload = {
  mode: "business",
  payer: "Client",
  trigger: "Client packet",
  outcome: "Accepted packet",
  open_question: "Which packet misses the first check?",
  steps: [
    { key: "intake", title: "Capture packet", actor: "Client", tag: "Unstructured Intake" },
    { key: "identify", title: "Identify case", actor: "Desk clerk", tag: "Rule Check" },
    { key: "signoff", title: "Reviewer sign-off", actor: "Reviewer", tag: "Human Liability" },
  ],
  citations: [{ source_id: "src-1", quote: "Of four packets, two were complete." }],
};

function run() {
  return hydrateDraft(seedNodes, seedEdges, payload, {
    nextNodeNumber: 1,
    sourceTitles: { "src-1": "Accounting packet sample" },
  });
}

describe("T14 draft hydration", () => {
  it("reuses, appends and wires the three steps as one serial route", () => {
    const result = run();
    const processes = result.nodes.filter((node) => node.data.family === "process");
    expect(processes.map((node) => node.data.title)).toEqual([
      "Capture packet",
      "Identify case",
      "Reviewer sign-off",
    ]);
    // The reused card keeps its known number; the new cards are honest nulls.
    expect(processes[0].id).toBe("print");
    expect(processes[0].data.activeSeconds).toBe(720);
    expect(processes[1].data.activeSeconds).toBeNull();
    expect(processes[2].data.activeSeconds).toBeNull();
    expect(processes[1].data.owner).toBe("Desk clerk");

    const flows = result.edges.filter((edge) => edge.relation === "flows_to");
    expect(flows.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      "demand->print",
      "print->step-1",
      "step-1->step-2",
      "step-2->score",
    ]);
    expect(flows.every((edge) => edge.sourceHandle === "volume_out")).toBe(true);

    // Each new step draws from the route's pool through its own resource wire.
    const resources = result.edges.filter((edge) => edge.relation === "uses_resource");
    expect(resources.some((edge) => edge.source === "operator-pool" && edge.target === "step-1")).toBe(true);
    expect(resources.some((edge) => edge.source === "operator-pool" && edge.target === "step-2")).toBe(true);
    expect(result.addedSteps).toBe(2);
  });

  it("attaches each selected excerpt as an unresolved evidence card", () => {
    const result = run();
    const evidence = result.nodes.filter((node) => node.data.family === "evidence");
    const sourced = evidence.find((node) => node.data.title === "Accounting packet sample excerpt");
    expect(sourced?.data.quote).toBe("Of four packets, two were complete.");
    expect(sourced?.data.review).toBe("unresolved");
    expect(result.addedEvidence).toBe(1);
    expect(
      result.edges.some(
        (edge) =>
          edge.relation === "attaches_evidence" &&
          edge.source === sourced?.id &&
          edge.target === "print",
      ),
    ).toBe(true);
  });

  it("never mutates the graph it is handed", () => {
    const before = JSON.stringify({ nodes: seedNodes, edges: seedEdges });
    run();
    expect(JSON.stringify({ nodes: seedNodes, edges: seedEdges })).toBe(before);
  });

  it("is deterministic: the same draft and graph produce the same ids", () => {
    expect(JSON.stringify(run())).toBe(JSON.stringify(run()));
  });
});
