import { describe, expect, it } from "vitest";
import { hydrateDraft } from "../../src/domain/hydrate";
import { seedEdges, seedNodes } from "../../src/domain/seed";

const payload = {
  mode: "business",
  payer: "Client",
  trigger: "Client packet",
  outcome: "Accepted packet",
  unit_label: "packet",
  decision_owner: "Firm owner",
  open_question: "Which packet misses the first check?",
  steps: [
    { key: "intake", title: "Capture packet", actor: "Client", tag: "Unstructured Intake" },
    { key: "identify", title: "Identify case", actor: "Desk clerk", tag: "Rule Check" },
    { key: "signoff", title: "Reviewer sign-off", actor: "Reviewer", tag: "Human Liability" },
  ],
  citations: [
    {
      source_id: "src-1",
      quote: "Of four packets, two were complete.",
      target_key: "signoff",
      excerpt_id: "ex_1",
      start: 4,
      end: 40,
      sha256: "a".repeat(64),
    },
  ],
};

function run(retain?: Record<string, string>) {
  return hydrateDraft(seedNodes, seedEdges, payload, {
    nextNodeNumber: 1,
    sourceTitles: { "src-1": "Accounting packet sample" },
    retain,
  });
}

describe("T14 draft hydration", () => {
  it("appends new steps with honest nulls instead of inheriting old numbers", () => {
    const result = run();
    const processes = result.nodes.filter((node) => node.data.family === "process");
    // The old print-shop card is untouched and off the new route.
    const print = processes.find((node) => node.id === "print");
    expect(print?.data.activeSeconds).toBe(720);
    expect(
      result.edges.some(
        (edge) =>
          (edge.source === "print" || edge.target === "print") && edge.relation === "flows_to",
      ),
    ).toBe(false);
    const added = processes.filter((node) => node.id !== "print");
    expect(added.map((node) => node.data.title)).toEqual([
      "Capture packet",
      "Identify case",
      "Reviewer sign-off",
    ]);
    // Nothing carries the shelf route's timing, rate or cost into accounting.
    for (const node of added) {
      expect(node.data.activeSeconds).toBeNull();
      expect(node.data.rateCentsPerHour).toBeNull();
      expect(node.data.unitCents).toBeNull();
    }
    const demand = result.nodes.find((node) => node.data.family === "demand");
    expect(demand?.data.unitLabel).toBe("packet");
    expect(demand?.data.decisionOwner).toBe("Firm owner");

    const flows = result.edges.filter((edge) => edge.relation === "flows_to");
    expect(flows.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      "demand->step-1",
      "step-1->step-2",
      "step-2->step-3",
      "step-3->score",
    ]);
    expect(flows.every((edge) => edge.sourceHandle === "volume_out")).toBe(true);

    // Each new step draws from the route's pool through its own resource wire.
    const resources = result.edges.filter((edge) => edge.relation === "uses_resource");
    expect(resources.some((edge) => edge.source === "operator-pool" && edge.target === "step-1")).toBe(true);
    expect(resources.some((edge) => edge.source === "operator-pool" && edge.target === "step-2")).toBe(true);
    expect(result.addedSteps).toBe(3);
  });

  it("reuses a card only when the caller names the operation it continues", () => {
    const result = run({ intake: "print" });
    const processes = result.nodes.filter((node) => node.data.family === "process");
    const retained = processes.find((node) => node.id === "print");
    expect(retained?.data.title).toBe("Capture packet");
    // Editing the same operation keeps the number that operation already has.
    expect(retained?.data.activeSeconds).toBe(720);
    expect(result.addedSteps).toBe(2);
    const flows = result.edges.filter((edge) => edge.relation === "flows_to");
    expect(flows.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      "demand->print",
      "print->step-1",
      "step-1->step-2",
      "step-2->score",
    ]);
  });

  it("attaches each selected excerpt as an unresolved evidence card", () => {
    const result = run();
    const evidence = result.nodes.filter((node) => node.data.family === "evidence");
    const sourced = evidence.find((node) => node.data.title === "Accounting packet sample excerpt");
    expect(sourced?.data.quote).toBe("Of four packets, two were complete.");
    expect(sourced?.data.review).toBe("unresolved");
    expect(sourced?.data.sourceId).toBe("src-1");
    expect(sourced?.data.sourceStart).toBe(4);
    expect(sourced?.data.sourceEnd).toBe(40);
    expect(sourced?.data.sourceSha256).toBe("a".repeat(64));
    expect(result.addedEvidence).toBe(1);
    expect(
      result.edges.some(
        (edge) =>
          edge.relation === "attaches_evidence" &&
          edge.source === sourced?.id &&
          edge.target === "step-3",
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
