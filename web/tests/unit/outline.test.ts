import { describe, expect, it } from "vitest";
import { buildOutline, buildOutlineModel, outlineOrder } from "../../src/domain/outline";
import { projectGraph } from "../../src/domain/project";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardEdge, BoardNode, CardData } from "../../src/domain/types";

function node(id: string, data: Partial<CardData> & { family: CardData["family"] }): BoardNode {
  return { id, type: "card", position: { x: 0, y: 0 }, data: { title: id, ...data } as CardData };
}

function wire(
  id: string,
  source: string,
  target: string,
  relation: BoardEdge["relation"],
  sourceHandle?: string,
): BoardEdge {
  const handles: Record<string, [string, string]> = {
    flows_to: ["volume_out", "volume_in"],
    uses_resource: ["resource_out", "resource_in"],
    attaches_evidence: ["evidence_out", "evidence_in"],
    targets: ["action_out", "action_in"],
    context: ["context_out", "context_in"],
  };
  return {
    id,
    source,
    target,
    sourceHandle: sourceHandle ?? handles[relation][0],
    targetHandle: handles[relation][1],
    relation,
  };
}

describe("outline order", () => {
  it("follows volume from demand, then the remaining cards by id", () => {
    // Expected before running: demand, print, score, then challenge < operator-pool < proof-evidence.
    expect(outlineOrder(seedNodes, seedEdges)).toEqual([
      "demand",
      "print",
      "score",
      "challenge",
      "operator-pool",
      "proof-evidence",
    ]);
    expect(buildOutline(seedNodes, seedEdges).map((row) => row.id)).toEqual([
      "demand",
      "print",
      "score",
      "challenge",
      "operator-pool",
      "proof-evidence",
    ]);
  });

  it("is the same whatever order the arrays arrive in", () => {
    const reversedNodes = [...seedNodes].reverse();
    const reversedEdges = [...seedEdges].reverse();
    expect(outlineOrder(reversedNodes, reversedEdges)).toEqual(outlineOrder(seedNodes, seedEdges));
  });

  it("reads a split's standard arm before its exception arm, then the shared outcome", () => {
    // The exception arm has the lower id; the arm rule must still put standard first.
    const nodes = [
      node("d", { family: "demand" }),
      node("s", { family: "decision" }),
      node("a-exception", { family: "process" }),
      node("z-standard", { family: "process" }),
      node("e", { family: "economics" }),
    ];
    const edges = [
      wire("w1", "d", "s", "flows_to"),
      wire("w2", "s", "z-standard", "flows_to", "standard_out"),
      wire("w3", "s", "a-exception", "flows_to", "exception_out"),
      wire("w4", "z-standard", "e", "flows_to"),
      wire("w5", "a-exception", "e", "flows_to"),
    ];
    expect(outlineOrder(nodes, edges)).toEqual(["d", "s", "z-standard", "a-exception", "e"]);
    const rows = buildOutline(nodes, edges);
    const split = rows.find((row) => row.id === "s");
    expect(split?.outgoing.map((summary) => summary.arm)).toEqual(["standard", "exception"]);
    expect(split?.outgoing[0].text).toBe("Volume out (standard arm) to z-standard");
    expect(split?.neighbours.downstream).toEqual(["z-standard", "a-exception"]);
  });

  it("keeps a volume cycle in the list, by id, after the cards it could place", () => {
    const nodes = [
      node("d", { family: "demand" }),
      node("p2", { family: "process" }),
      node("p1", { family: "process" }),
    ];
    const edges = [
      wire("w1", "d", "p1", "flows_to"),
      wire("w2", "p1", "p2", "flows_to"),
      wire("w3", "p2", "p1", "flows_to"),
    ];
    expect(outlineOrder(nodes, edges)).toEqual(["d", "p1", "p2"]);
  });

  it("ignores a wire whose end is missing instead of throwing", () => {
    const rows = buildOutline(seedNodes, [...seedEdges, wire("ghost", "print", "nowhere", "flows_to")]);
    expect(rows.find((row) => row.id === "print")?.outgoing.map((summary) => summary.counterpartId)).not.toContain("nowhere");
  });
});

describe("outline rows", () => {
  const rows = buildOutline(seedNodes, seedEdges);
  const row = (id: string) => rows.find((candidate) => candidate.id === id)!;

  it("summarises each wire with its relation and counterpart", () => {
    const print = row("print");
    expect(print.incoming.map((summary) => [summary.relation, summary.counterpartId])).toEqual([
      ["flows_to", "demand"],
      ["uses_resource", "operator-pool"],
      ["attaches_evidence", "proof-evidence"],
      ["targets", "challenge"],
    ]);
    expect(print.incoming.map((summary) => summary.text)).toEqual([
      "Volume in from Shelf-label orders",
      "Minutes in from Operator time",
      "Claim in from Proof approval",
      "Action in from Challenge the bottleneck",
    ]);
    expect(print.outgoing.map((summary) => summary.text)).toEqual(["Volume out to Shop contribution"]);
    expect(print.incoming[0]).toMatchObject({ kind: "volume", counterpartTitle: "Shelf-label orders" });
  });

  it("groups neighbours as upstream, downstream, sources and related", () => {
    expect(row("print").neighbours).toEqual({
      upstream: ["demand"],
      downstream: ["score"],
      sources: ["proof-evidence"],
      attachedTo: [],
      related: ["challenge", "operator-pool"],
    });
    expect(row("proof-evidence").neighbours.attachedTo).toEqual(["print"]);
    expect(row("proof-evidence").neighbours.sources).toEqual([]);
  });

  it("states the unit only where the card says it", () => {
    expect(row("demand").unit).toBe("order");
    expect(row("print").unit).toBe("order");
    expect(row("operator-pool").unit).toBe("minutes");
    expect(row("score").unit).toBe("CAD");
    expect(row("challenge").unit).toBeNull();
  });

  it("reports no issue for a complete step and a note for an unreviewed claim", () => {
    expect(row("print").issue).toBeNull();
    expect(row("print").description).toBe(
      "Process Print labels, unit order. 1 volume in, 1 volume out. No open issue.",
    );
    expect(row("proof-evidence").issue).toMatchObject({
      code: "claim_not_supported",
      severity: "note",
      text: "The claim is assumed, not supported by a reviewer.",
    });
  });

  it("names a missing capacity, an unknown time and an unknown cost", () => {
    const nodes = seedNodes.map((candidate) => {
      if (candidate.id === "operator-pool") return { ...candidate, data: { ...candidate.data, availableSeconds: null } };
      if (candidate.id === "print") return { ...candidate, data: { ...candidate.data, activeSeconds: null, rateCentsPerHour: null } };
      return candidate;
    });
    const result = buildOutline(nodes, seedEdges);
    const pool = result.find((entry) => entry.id === "operator-pool")!;
    expect(pool.issue).toMatchObject({ code: "missing_capacity", text: "Available minutes for this pool are unknown." });
    const print = result.find((entry) => entry.id === "print")!;
    expect(print.issues.map((issue) => issue.code)).toEqual(["unknown_time", "unknown_cost"]);
    expect(print.issues[1].text).toBe("Cost is unknown: labour rate.");
  });

  it("flags unknown price and unknown variable cost on the demand and outcome cards", () => {
    const nodes = seedNodes.map((candidate) => {
      if (candidate.id === "demand") return { ...candidate, data: { ...candidate.data, unitPriceCents: null } };
      if (candidate.id === "score") return { ...candidate, data: { ...candidate.data, variableBasis: "unknown" as const } };
      return candidate;
    });
    const result = buildOutline(nodes, seedEdges);
    expect(result.find((entry) => entry.id === "demand")?.issue?.code).toBe("unknown_price");
    expect(result.find((entry) => entry.id === "score")?.issue?.code).toBe("unknown_variable_cost");
  });

  it("puts an error before a note and names a step with no volume wire", () => {
    const edges = seedEdges.filter((edge) => edge.id !== "flow-print-score");
    const result = buildOutline(seedNodes, edges);
    const print = result.find((entry) => entry.id === "print")!;
    expect(print.issue).toMatchObject({ code: "no_volume_out", severity: "error" });
    expect(result.find((entry) => entry.id === "score")?.issue?.code).toBe("no_volume_in");
  });

  it("flags an unwired arm on a split", () => {
    const nodes = [node("d", { family: "demand" }), node("s", { family: "decision", standardCases: 3, exceptionCases: 1 })];
    const edges = [wire("w1", "d", "s", "flows_to")];
    const split = buildOutline(nodes, edges).find((entry) => entry.id === "s")!;
    expect(split.issues.map((issue) => issue.code)).toEqual(["standard_arm_unwired", "exception_arm_unwired"]);
  });

  it("attaches a projection diagnostic that names one card, and keeps the rest general", () => {
    const projection = {
      diagnostics: [
        { severity: "error" as const, code: "batch_size", message: "“Print labels” needs a whole batch size greater than zero." },
        { severity: "error" as const, code: "missing_resource", message: "Add a capacity card and assign the process to its pool." },
      ],
    };
    const model = buildOutlineModel(seedNodes, seedEdges, projection);
    expect(model.rows.find((entry) => entry.id === "print")?.issue).toMatchObject({
      code: "batch_size",
      severity: "error",
    });
    expect(model.general.map((diagnostic) => diagnostic.code)).toEqual(["missing_resource"]);
  });

  it("reads a real projection: a pool/field mismatch lands on the step it names", () => {
    const nodes = seedNodes.map((candidate) =>
      candidate.id === "print" ? { ...candidate, data: { ...candidate.data, resourceId: "other" } } : candidate,
    );
    const projection = projectGraph(nodes, seedEdges, 6);
    expect(projection.diagnostics.map((diagnostic) => diagnostic.code)).toContain("resource_mismatch");
    const result = buildOutline(nodes, seedEdges, projection);
    expect(result.find((entry) => entry.id === "print")?.issue?.code).toBe("resource_mismatch");
  });
});

describe("outline with duplicate titles", () => {
  const nodes = [
    node("demand", { family: "demand", title: "Orders", unitLabel: "order", unitPriceCents: 100 }),
    node("step-1", { family: "process", title: "Review", resourceId: "p", activeSeconds: 60, rateCentsPerHour: 1, unitCents: 0, setupCents: 0 }),
    node("step-2", { family: "process", title: "Review", resourceId: "p", activeSeconds: 60, rateCentsPerHour: 1, unitCents: 0, setupCents: 0 }),
    node("out", { family: "economics", title: "Outcome", fixedWeeklyCents: 0, variableBasis: "excluded" }),
  ];
  const edges = [
    wire("w1", "demand", "step-1", "flows_to"),
    wire("w2", "step-1", "step-2", "flows_to"),
    wire("w3", "step-2", "out", "flows_to"),
  ];

  it("disambiguates two cards with the same title by id", () => {
    const rows = buildOutline(nodes, edges);
    expect(rows.map((row) => row.label)).toEqual(["Orders", "Review (step-1)", "Review (step-2)", "Outcome"]);
    const first = rows.find((row) => row.id === "step-1")!;
    expect(first.title).toBe("Review");
    expect(first.outgoing[0]).toMatchObject({
      counterpartId: "step-2",
      counterpartTitle: "Review",
      counterpartLabel: "Review (step-2)",
      text: "Volume out to Review (step-2)",
    });
    expect(first.incoming[0].text).toBe("Volume in from Orders");
    expect(first.description).toContain("Process Review (step-1)");
  });

  it("does not guess which duplicate a title-based diagnostic means", () => {
    const projection = {
      diagnostics: [{ severity: "error" as const, code: "batch_size", message: "“Review” needs a whole batch size greater than zero." }],
    };
    const model = buildOutlineModel(nodes, edges, projection);
    expect(model.rows.every((row) => !row.issues.some((issue) => issue.code === "batch_size"))).toBe(true);
    expect(model.general).toHaveLength(1);
  });
});
