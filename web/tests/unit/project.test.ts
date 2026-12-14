import { describe, expect, it } from "vitest";
import { capacityKey, decisionDriver, projectGraph } from "../../src/domain/project";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { ROUTE_PRESETS } from "../../src/state/blueprint";
import { semanticDigest } from "../../src/domain/semantic";
import { validateConnection } from "../../src/domain/connections";
import { toGraphPayload } from "../../src/domain/snapshot";
import { evaluateRun, ReplayRequestError } from "../../src/replay/entry";

function graph(route: "individual" | "pooled" = "individual") {
  return seedNodes.map((node) =>
    node.id === "print"
      ? { ...node, data: { ...node.data, ...ROUTE_PRESETS[route] } }
      : node,
  );
}

function run(units: number, route: "individual" | "pooled" = "individual") {
  return projectGraph(graph(route), seedEdges, units);
}

describe("graph projection into the reference engine", () => {
  it("refuses duplicate resource identities in either node order, even for replay", () => {
    const pool = seedNodes.find((n) => n.id === "operator-pool")!;
    const other = { ...pool, id: "second", data: { ...pool.data, availableSeconds: 720 } };
    const first = [...graph(), other], second = [other, ...graph()];
    expect(semanticDigest(first, seedEdges)).toBe(semanticDigest(second, seedEdges));
    for (const nodes of [first, second]) {
      expect(projectGraph(nodes, seedEdges, 6)).toMatchObject({
        scenario: null, result: null, diagnostics: [{ severity: "error", code: "duplicate_resource" }],
      });
      expect(() => evaluateRun({ baseline: toGraphPayload(nodes, seedEdges),
        candidate: toGraphPayload(graph(), seedEdges) })).toThrow(ReplayRequestError);
    }
  });

  it("never lets the last wire choose a pool, including a saved draft with no field assignment", () => {
    const pool = seedNodes.find((n) => n.id === "operator-pool")!;
    const other = { ...pool, id: "second", data: { ...pool.data, resourceId: "other", availableSeconds: 720 } };
    const nodes = [...graph().map((n) => n.id === "print" ? { ...n, data: { ...n.data, resourceId: undefined } } : n), other];
    const wire = { ...seedEdges.find((e) => e.id === "pool-print")!, id: "other-wire", source: other.id };
    const first = [...seedEdges, wire], second = [wire, ...seedEdges];
    expect(semanticDigest(nodes, first)).toBe(semanticDigest(nodes, second));
    expect(projectGraph(nodes, seedEdges, 6).result?.feasible?.units).toBe(6);
    expect(validateConnection(nodes, seedEdges, { sourceId: other.id, targetId: "print", relation: "uses_resource" }))
      .toMatchObject({ ok: false });
    for (const edges of [first, second]) {
      expect(projectGraph(nodes, edges, 6)).toMatchObject({
        scenario: null, result: null, diagnostics: [{ severity: "error", code: "multiple_resource_wires" }],
      });
      expect(() => evaluateRun({ baseline: toGraphPayload(nodes, seedEdges),
        candidate: toGraphPayload(nodes, edges) })).toThrow(ReplayRequestError);
    }
  });

  it("reproduces the six-order individual row", () => {
    const { result, diagnostics } = run(6);
    expect(diagnostics.filter((item) => item.severity === "error")).toEqual([]);
    expect(result?.requested.status).toBe("pass");
    expect(result?.feasible?.units).toBe(6);
    expect(result?.feasible?.profitCents).toBe("7200");
    expect(result?.requested.pools[0].usedTicks).toBe("43200000");
  });

  it("reproduces the six-order pooled row", () => {
    const { result } = run(6, "pooled");
    expect(result?.feasible?.units).toBe(6);
    expect(result?.feasible?.profitCents).toBe("4200");
    expect(result?.requested.pools[0].usedTicks).toBe("38400000");
  });

  it("blocks ten individual orders at eight but serves ten pooled", () => {
    const individual = run(10);
    expect(individual.result?.requested.status).toBe("blocked");
    expect(individual.result?.feasible?.units).toBe(8);
    expect(individual.result?.feasible?.profitCents).toBe("9600");

    const pooled = run(10, "pooled");
    expect(pooled.result?.requested.status).toBe("pass");
    expect(pooled.result?.feasible?.units).toBe(10);
    expect(pooled.result?.feasible?.profitCents).toBe("12600");
  });

  it("fails a five-day promise against a three-day buyer deadline", () => {
    const nodes = graph("pooled").map((node) =>
      node.id === "demand"
        ? { ...node, data: { ...node.data, promisedDays: 5, buyerMaxDays: 3 } }
        : node,
    );
    const { result } = projectGraph(nodes, seedEdges, 10);
    expect(result?.requested.failedGates).toContain("delivery_window");
    expect(result?.feasible?.units).toBe(0);
  });

  it("returns unknown when the deadline is not recorded", () => {
    const nodes = graph().map((node) =>
      node.id === "demand"
        ? { ...node, data: { ...node.data, promisedDays: 2, buyerMaxDays: null } }
        : node,
    );
    const { result } = projectGraph(nodes, seedEdges, 6);
    expect(result?.requested.unknownGates).toContain("delivery_window");
    expect(result?.requested.status).toBe("unknown");
    expect(result?.feasible).toBeNull();
  });

  it("lets an actor-label-only change alter zero dollars", () => {
    const before = run(10).result?.feasible?.profitCents;
    const relabelled = graph().map((node) =>
      node.id === "print"
        ? { ...node, data: { ...node.data, actor: "A different label" } }
        : node,
    );
    const after = projectGraph(relabelled, seedEdges, 10).result?.feasible?.profitCents;
    expect(after).toBe(before);
  });

  it("suppresses money but keeps throughput when price is unknown", () => {
    const nodes = graph("pooled").map((node) =>
      node.id === "demand"
        ? { ...node, data: { ...node.data, unitPriceCents: null } }
        : node,
    );
    const { result } = projectGraph(nodes, seedEdges, 10);
    expect(result?.feasible?.units).toBe(10);
    expect(result?.feasible?.profitCents).toBeNull();
  });

  it("charges a review step to the same operator pool", () => {
    const nodes = [
      ...graph(),
      {
        id: "review",
        type: "card" as const,
        position: { x: 0, y: 0 },
        data: {
          family: "process" as const,
          title: "Review proof",
          resourceId: "operator",
          batchSize: 1,
          activeSeconds: 60,
          setupSeconds: 0,
          rateCentsPerHour: 4500,
          reworkBps: 0,
          unitCents: 0,
          repeatCents: 0,
          setupCents: 0,
        },
      },
    ];
    const edges = [
      ...seedEdges.filter((edge) => edge.id !== "flow-demand-print"),
      {
        id: "flow-demand-review",
        source: "demand",
        target: "review",
        sourceHandle: "volume_out",
        targetHandle: "volume_in",
        relation: "flows_to" as const,
      },
      {
        id: "flow-review-print",
        source: "review",
        target: "print",
        sourceHandle: "volume_out",
        targetHandle: "volume_in",
        relation: "flows_to" as const,
      },
    ];
    const { result } = projectGraph(nodes, edges, 10);
    expect(result?.requested.status).toBe("blocked");
    expect(result?.feasible?.units).toBe(7);
    expect(result?.feasible?.profitCents).toBe("7875");
    expect(result?.requested.pools[0].usedTicks).toBe("78000000");
  });

  it("returns a topology diagnostic for a disconnected process, never a number", () => {
    const nodes = [
      ...graph(),
      {
        id: "orphan",
        type: "card" as const,
        position: { x: 0, y: 0 },
        data: {
          family: "process" as const,
          title: "Orphan step",
          resourceId: "operator",
          batchSize: 1,
          activeSeconds: 60,
          setupSeconds: 0,
        },
      },
    ];
    const projection = projectGraph(nodes, seedEdges, 10);
    expect(projection.result).toBeNull();
    expect(projection.diagnostics[0].code).toBe("topology");
  });

  it("refuses a process whose pool field disagrees with its resource wire", () => {
    const nodes = graph().map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, resourceId: "ghost" } } : node,
    );
    const projection = projectGraph(nodes, seedEdges, 10);
    expect(projection.result).toBeNull();
    expect(projection.diagnostics.some((item) => item.code === "resource_mismatch")).toBe(true);
  });

  it("uses the resource wire as the authority when no field disagrees", () => {
    const nodes = graph().map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, resourceId: undefined } } : node,
    );
    const projection = projectGraph(nodes, seedEdges, 10);
    expect(projection.result).not.toBeNull();
    expect(projection.result?.requested.pools[0].id).toBe("operator");
  });

  it("names the unresolved input that changes the decision", () => {
    expect(decisionDriver(graph(), run(10))).toContain("operator");
    const noPrice = graph().map((node) =>
      node.id === "demand" ? { ...node, data: { ...node.data, unitPriceCents: null } } : node,
    );
    const driver = decisionDriver(noPrice, projectGraph(noPrice, seedEdges, 6));
    expect(driver).toContain("selling price");
  });

  it("never lets card order turn a failed approval into a passing route", () => {
    const contradictory = graph().map((node) => {
      if (node.id === "print") {
        return { ...node, data: { ...node.data, gates: [{ id: "authorized_release", state: "fail" as const }] } };
      }
      if (node.id === "demand") {
        return {
          ...node,
          data: { ...node.data, gates: [{ id: "authorized_release", state: "pass" as const }] },
        };
      }
      return node;
    });
    // Same two records, both node orders: the failed approval must survive.
    for (const order of [contradictory, [...contradictory].reverse()]) {
      const projection = projectGraph(order, seedEdges, 10);
      // Same answer for both orderings: the strictest state wins.
      expect(projection.result?.requested.failedGates).toContain("authorized_release");
      expect(projection.result?.feasible?.units).toBe(0);
      expect(
        projection.diagnostics.some((item) => item.code === "gate_conflict"),
      ).toBe(true);
    }
    // A single card carrying the gate twice cannot contradict itself either.
    const duplicated = graph().map((node) =>
      node.id === "print"
        ? {
            ...node,
            data: {
              ...node.data,
              gates: [
                { id: "authorized_release", state: "pass" as const },
                { id: "authorized_release", state: "unknown" as const },
              ],
            },
          }
        : node,
    );
    expect(projectGraph(duplicated, seedEdges, 10).result?.requested.unknownGates).toContain(
      "authorized_release",
    );
  });

  it("keeps the stricter service promise when a card records the deadline gate", () => {
    const nodes = graph("pooled").map((node) =>
      node.id === "demand"
        ? {
            ...node,
            data: {
              ...node.data,
              promisedDays: 5,
              buyerMaxDays: 3,
              gates: [{ id: "delivery_window", state: "pass" as const }],
            },
          }
        : node,
    );
    const projection = projectGraph(nodes, seedEdges, 10);
    expect(projection.result?.requested.failedGates).toContain("delivery_window");
    expect(projection.diagnostics.some((item) => item.code === "delivery_window_conflict")).toBe(
      true,
    );
  });

  it("keys practice capacity from the engine on both routes", () => {    // Individual: 12 min/order against 100 min, then 220 min.
    expect(capacityKey(run(6).scenario, "operator")).toEqual({
      now: 8,
      transfer: 18,
      binding: "operator",
      bindingTransfer: "operator",
    });
    // Pooled: a 10-order batch paid 16 setup minutes each, so 12 orders cannot fit.
    expect(capacityKey(run(6, "pooled").scenario, "operator")).toEqual({
      now: 10,
      transfer: 21,
      binding: "operator",
      bindingTransfer: "operator",
    });
    expect(capacityKey(null, "operator")).toEqual({
      now: null,
      transfer: null,
      binding: null,
      bindingTransfer: null,
    });
  });
  // Handbook 9 acceptance: "two contradictory legacy records with same ID ...
  // Unsupported legacy ambiguity gives a diagnostic." An unrecorded deadline is
  // ambiguity, and a card that says "pass" must not resolve it silently.
  it("refuses to read a recorded delivery pass as a release when the deadline is unknown", () => {
    const recorded = graph("pooled").map((node) =>
      node.id === "demand"
        ? {
            ...node,
            data: {
              ...node.data,
              promisedDays: 2,
              buyerMaxDays: null,
              gates: [{ id: "delivery_window", state: "pass" as const }],
            },
          }
        : node,
    );
    const projection = projectGraph(recorded, seedEdges, 10);
    expect(projection.result?.requested.unknownGates).toContain("delivery_window");
    expect(projection.result?.requested.failedGates).not.toContain("delivery_window");
    expect(projection.scenario?.gates).toContainEqual({ id: "delivery_window", state: "unknown" });
    expect(projection.diagnostics.some((item) => item.code === "delivery_window_unrecorded")).toBe(
      true,
    );

    // Without the card gate the same graph must answer the same way: the
    // presence of an approval cannot be what makes an unknown deadline known.
    const bare = recorded.map((node) =>
      node.id === "demand" ? { ...node, data: { ...node.data, gates: [] } } : node,
    );
    const bareProjection = projectGraph(bare, seedEdges, 10);
    expect(bareProjection.result?.requested.unknownGates).toContain("delivery_window");
    expect(bareProjection.result?.feasible).toEqual(projection.result?.feasible);
  });
  it("does not release work when the card approves a window and no deadline exists", () => {
    // The earlier fix covered one missing number; when NEITHER is recorded the
    // block was skipped entirely, so a card's "pass" still released the work.
    const nodes = graph("pooled").map((node) =>
      node.id === "demand"
        ? {
            ...node,
            data: {
              ...node.data,
              promisedDays: null,
              buyerMaxDays: null,
              gates: [{ id: "delivery_window", state: "pass" as const }],
            },
          }
        : node,
    );
    const projection = projectGraph(nodes, seedEdges, 10);
    expect(projection.result?.requested.unknownGates).toContain("delivery_window");
    expect(projection.result?.requested.failedGates).not.toContain("delivery_window");
    expect(projection.diagnostics.some((item) => item.code === "delivery_window_unrecorded")).toBe(
      true,
    );
    // The same graph without the card gate has no delivery_window gate at all —
    // and still releases nothing on that condition, so the card's presence is
    // not what decides whether the work can go.
    const bare = nodes.map((node) =>
      node.id === "demand" ? { ...node, data: { ...node.data, gates: [] } } : node,
    );
    const bareProjection = projectGraph(bare, seedEdges, 10);
    expect(bareProjection.result?.requested.unknownGates ?? []).not.toContain("delivery_window");
    expect(
      bareProjection.scenario?.gates.some(
        (gate) => gate.id === "delivery_window" && gate.state === "pass",
      ) ?? false,
    ).toBe(false);
  });
  it("never softens a recorded delivery fail just because a number is missing", () => {
    // The ambiguity rule exists to stop an optimistic "pass" releasing work with
    // no deadline. A recorded "fail" is the strictest state and must survive.
    const nodes = graph("pooled").map((node) =>
      node.id === "demand"
        ? {
            ...node,
            data: {
              ...node.data,
              promisedDays: null,
              buyerMaxDays: 5,
              gates: [{ id: "delivery_window", state: "fail" as const }],
            },
          }
        : node,
    );
    const projection = projectGraph(nodes, seedEdges, 10);
    expect(projection.result?.requested.failedGates).toContain("delivery_window");
    expect(projection.result?.requested.status).toBe("blocked");
  });
});
