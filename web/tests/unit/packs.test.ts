import { describe, expect, it } from "vitest";
import { projectGraph } from "../../src/domain/project";
import { projectRouted } from "../../src/domain/routedProjection";
import { simulateRouted } from "../../src/engine/routed.mjs";
import { fromGraphPayload, toGraphPayload } from "../../src/domain/snapshot";
import { auditCatalog, instantiatePack, listPacks, packById, packRef, searchPacks, validatePack } from "../../src/domain/packs";
import { seedFor, seedFromPack } from "../../src/domain/seeds";
import type { BoardEdge, BoardNode } from "../../src/domain/types";

/** Apply a pack's proposed change to an instantiated graph, by pack-local id. */
function applyChange(nodes: BoardNode[], prefix: string, changeId: string): BoardNode[] {
  const pack = listPacks().find((candidate) =>
    candidate.alternatives.some((change) => change.id === changeId),
  );
  const change = pack?.alternatives.find((candidate) => candidate.id === changeId);
  if (!change) throw new Error("unknown change " + changeId);
  return nodes.map((node) =>
    node.id === `${prefix}-${change.nodeId}`
      ? { ...node, data: { ...node.data, [change.field]: change.value } }
      : node,
  );
}

function unitsFor(nodes: BoardNode[], edges: BoardEdge[], requested: number) {
  return projectGraph(nodes, edges, requested).result?.feasible?.units ?? null;
}

describe("scenario pack manifest", () => {
  it("admits every registered pack", () => {
    expect(auditCatalog()).toEqual([]);
    for (const pack of listPacks()) {
      expect(validatePack(pack).ok).toBe(true);
    }
  });

  it("remaps ids on instantiation and keeps two copies independent", () => {
    const pack = packById("ap-exception");
    expect(pack).toBeTruthy();
    const first = instantiatePack(pack!);
    const second = instantiatePack(pack!);
    // Same shape, separate objects and namespaced ids.
    expect(first.nodes.map((node) => node.id)).toEqual(second.nodes.map((node) => node.id));
    expect(first.nodes.every((node) => node.id.startsWith("ap-"))).toBe(true);
    expect(first.nodes[0]).not.toBe(second.nodes[0]);
    expect(first.nodes[0].data).not.toBe(second.nodes[0].data);
    first.nodes[0].data.title = "edited in copy one";
    expect(second.nodes[0].data.title).not.toBe("edited in copy one");
    // Unknowns stay unknown and a gate keeps its owner across save/reload.
    const review = first.nodes.find((node) => node.id === "ap-release");
    expect(review?.data.gates?.[0]).toMatchObject({
      id: "authorized_release",
      reviewer: "AP lead",
      state: "pass",
    });
    const roundTripped = fromGraphPayload(toGraphPayload(first.nodes, first.edges));
    expect(roundTripped.nodes.find((node) => node.id === "ap-match")?.data.activeSeconds).toBe(480);
    expect(roundTripped.edges.some((edge) => edge.source === "ap-clerk-pool")).toBe(true);
  });

  it("reproduces the handbook's two-pool AP fixture through the engine", () => {
    const pack = packById("ap-exception")!;
    const seed = instantiatePack(pack);
    const baseline = unitsFor(seed.nodes, seed.edges, 20);
    expect(baseline).toBe(15);

    const prefilled = applyChange(
      applyChange(seed.nodes, pack.idPrefix, "prefill-evidence"),
      pack.idPrefix,
      "added-review",
    );
    // At the pack's 42 reviewer minutes the prefilled route completes one fewer.
    expect(unitsFor(prefilled, seed.edges, 20)).toBe(14);

    for (const [minutes, expected] of [
      [45, 15],
      [48, 16],
    ] as const) {
      const reviewer = prefilled.map((node) =>
        node.id === "ap-reviewer-pool"
          ? { ...node, data: { ...node.data, availableSeconds: minutes * 60 } }
          : node,
      );
      expect(unitsFor(reviewer, seed.edges, 20)).toBe(expected);
    }

    // An unknown required approval suppresses the result rather than guessing.
    const held = prefilled.map((node) =>
      node.id === "ap-release"
        ? {
            ...node,
            data: { ...node.data, gates: [{ id: "authorized_release", state: "unknown" as const }] },
          }
        : node,
    );
    expect(projectGraph(held, seed.edges, 20).result?.feasible).toBeNull();
  });

  it("keeps a retail promise inside its capacity and its price", () => {
    const pack = packById("retail-order")!;
    const seed = instantiatePack(pack);
    expect(unitsFor(seed.nodes, seed.edges, 12)).toBe(12);
    expect(unitsFor(seed.nodes, seed.edges, 13)).toBe(12);
    const result = projectGraph(seed.nodes, seed.edges, 12).result;
    // 12 paid orders at CAD 42.00 against CAD 29.00 of supplier charge, carrier
    // fee, refund allowance and acquisition spend, less labour and CAD 180 of
    // weekly fixed cost: the modeled week does not cover its costs, and the pack
    // now says so instead of printing a contribution that omitted the charge.
    expect(result?.feasible?.profitCents).toBe("-6600");
    expect(result?.currency).toBe("CAD");
    // The pack's more conservative change loses throughput in the same week.
    const confirmFirst = applyChange(seed.nodes, pack.idPrefix, "confirm-first");
    expect(unitsFor(confirmFirst, seed.edges, 12)).toBe(10);
  });

  it("gives every published pack a computable route and a binding pool", () => {
    // Per-pack engine sanity: the case opens, the requested volume is answered,
    // and the binding pool is named. A new industry cannot ship a dead graph.
    const expected: Record<string, number> = {
      "retail-order": 12,
      "ap-exception": 15,
      "sales-quote": 6,
      "presales-config": 6,
      "renewal-window": 6,
      "fde-acceptance": 3,
      "glazing-release": 6,
      "freight-load": 10,
    };
    for (const pack of listPacks()) {
      const seed = instantiatePack(pack);
      const demand = seed.nodes.find((node) => node.data.family === "demand");
      const requested = demand?.data.requestedUnits ?? 0;
      if (pack.graph.schema_version === 2) {
        // A routed pack compiles to routed-week/1 and releases the seeded cohort.
        const compiled = projectRouted(seed.nodes, seed.edges);
        expect(compiled.spec, pack.id).not.toBeNull();
        expect(compiled.diagnostics.filter((item) => item.severity === "error"), pack.id).toEqual([]);
        const result = simulateRouted(compiled.spec!);
        expect(result.ledger.completed, pack.id).toBe(pack.id === "ap-routed" ? 8 : expected[pack.id]);
        expect(result.ledger.held, pack.id).toBe(pack.id === "ap-routed" ? 2 : 0);
        continue;
      }
      const projection = projectGraph(seed.nodes, seed.edges, requested);
      expect(projection.result, pack.id).not.toBeNull();
      expect(projection.diagnostics.filter((item) => item.severity === "error"), pack.id).toEqual([]);
      expect(projection.result?.feasible?.units, pack.id).toBe(expected[pack.id]);
      // Every pack has a finite capacity: one more unit is blocked.
      const beyond = projectGraph(seed.nodes, seed.edges, requested + 1);
      expect(beyond.result?.requested.status, pack.id).toBe("blocked");
      // A priced pack must model money; an internal one must not invent it.
      if (pack.mainMetric.kind === "contribution") {
        expect(projection.result?.feasible?.profitCents, pack.id).not.toBeNull();
      }
    }
  });

  it("finds a pack by the business problem, not by its title", () => {
    expect(searchPacks("invoice").map((pack) => pack.id)).toContain("ap-exception");
    expect(searchPacks("order").map((pack) => pack.id)).toContain("retail-order");
    expect(searchPacks("quarterly tax filing")).toEqual([]);
    expect(searchPacks("").length).toBe(listPacks().length);
  });

  it("keeps the three original starts through the compatibility adapter", () => {
    for (const kind of ["shelf", "accounting", "blank"] as const) {
      const seed = seedFor(kind);
      expect(seed.nodes.length).toBeGreaterThan(0);
      expect(seed.pack).toBeUndefined();
    }
    // The shelf ids are unchanged, so every saved branch still opens.
    expect(seedFor("shelf").nodes[0].id).toBe("demand");
    expect(seedFromPack("ap-exception")?.pack?.id).toBe("ap-exception");
    expect(seedFromPack("not-a-pack")).toBeNull();
  });
});
describe("the handbook's hand calculation, in full", () => {
  const pack = packById("ap-exception")!;
  const seed = instantiatePack(pack);

  function loads(nodes: BoardNode[], requested: number) {
    const result = projectGraph(nodes, seed.edges, requested).result!;
    const minutes = (id: string) => {
      const pool = result.feasible?.pools.find((entry) => entry.id === id);
      return pool?.usedTicks === undefined || pool?.usedTicks === null
        ? null
        : Number(pool.usedTicks) / 600_000;
    };
    return {
      units: result.feasible?.units ?? null,
      clerk: minutes("clerk"),
      reviewer: minutes("reviewer"),
      profit: result.feasible?.profitCents ?? null,
    };
  }

  function prefilled(reviewerMinutes: number) {
    const changed = applyChange(
      applyChange(seed.nodes, pack.idPrefix, "prefill-evidence"),
      pack.idPrefix,
      "added-review",
    ).map((node) =>
      node.id === "ap-reviewer-pool"
        ? { ...node, data: { ...node.data, availableSeconds: reviewerMinutes * 60 } }
        : node,
    );
    return changed;
  }

  it("releases 56 clerk minutes and adds 14 reviewer minutes at 14 completed cases", () => {
    // Baseline at the common output of 14 cases: 8 clerk and 2 reviewer minutes.
    expect(loads(seed.nodes, 14)).toMatchObject({
      units: 14,
      clerk: 112,
      reviewer: 28,
      profit: null,
    });
    // Prefill at the same 14 cases: 4 clerk and 3 reviewer minutes.
    expect(loads(prefilled(42), 14)).toMatchObject({
      units: 14,
      clerk: 56,
      reviewer: 42,
      profit: null,
    });
  });

  it("keeps the 45-47 tie and makes 48 the first sixteen-case week", () => {
    // The baseline never moves: the clerk pool binds at fifteen.
    expect(loads(seed.nodes, 20).units).toBe(15);
    expect(loads(prefilled(42), 20).units).toBe(14);
    for (const minutes of [45, 46, 47]) {
      expect(loads(prefilled(minutes), 20).units).toBe(15);
    }
    expect(loads(prefilled(48), 20).units).toBe(16);
  });

  it("keeps the monetary effect unknown until a cost basis exists", () => {
    expect(loads(prefilled(48), 20).profit).toBeNull();
  });

  it("carries a redesign that loses on its own, not only in the pair", () => {
    // The pack's declared countercase has to be a real one: applying the added
    // review alone completes 14 against the baseline's 15 at 42 minutes.
    const reviewOnly = applyChange(seed.nodes, pack.idPrefix, "added-review");
    expect(loads(reviewOnly, 20).units).toBe(14);
    // And the faster match alone wins, which is why the case is the pair.
    const matchOnly = applyChange(seed.nodes, pack.idPrefix, "prefill-evidence");
    expect(loads(matchOnly, 20).units).toBe(20);
  });
});

describe("the case contract travels with the instantiated project", () => {
  it("keeps artifact, exception, rival, reversing observation and limits", () => {
    for (const pack of listPacks()) {
      const reference = packRef(pack);
      expect(reference.artifact, pack.id).toBe(pack.artifact);
      expect(reference.exception, pack.id).toBe(pack.exception);
      expect(reference.rival, pack.id).toBe(pack.rival);
      expect(reference.reversingObservation, pack.id).toBe(pack.reversingObservation);
      expect(reference.limitations.length, pack.id).toBeGreaterThan(20);
      const seed = instantiatePack(pack);
      expect(seed.pack?.limitations, pack.id).toBe(pack.limitations);
    }
  });
});

describe("the presales pack names the matrix revision it was built on", () => {
  it("carries the revision on the gate and on the claim", () => {
    const pack = packById("presales-config")!;
    const gate = pack.graph.nodes
      .flatMap((node) => node.data.gates ?? [])
      .find((entry) => entry.id === "matrix_current");
    expect(gate?.condition).toContain("v4.2");
    expect(gate?.condition).toContain("2026-10-17");
    const claim = pack.graph.nodes.find((node) => node.id === "evidence-matrix");
    expect(claim?.data.period).toContain("v4.2");
    // "current policy" is not a revision: the case says which one it quotes.
    expect(claim?.data.period).not.toBe("current policy");
  });
  // Handbook 9 item 2: "Two newly instantiated copies have independent state."
  // A one-level spread copies the card but shares its gates, field metadata,
  // provenance and register rows, so editing copy A's gate rule changed copy B.
  it("deep-clones every nested datum so two copies cannot share a gate", () => {
    const pack = packById("ap-exception");
    const first = instantiatePack(pack!);
    const second = instantiatePack(pack!);
    const withGates = (nodes: BoardNode[]) =>
      nodes.find((node) => (node.data.gates ?? []).length > 0);
    const a = withGates(first.nodes);
    const b = withGates(second.nodes);
    expect(a && b).toBeTruthy();
    expect(a!.data.gates).not.toBe(b!.data.gates);
    a!.data.gates![0].state = a!.data.gates![0].state === "fail" ? "pass" : "fail";
    expect(b!.data.gates![0].state).not.toBe(a!.data.gates![0].state);

    const withMeta = (nodes: BoardNode[]) =>
      nodes.find((node) => Object.keys(node.data.fieldMeta ?? {}).length > 0);
    const c = withMeta(first.nodes);
    const d = withMeta(second.nodes);
    if (c && d) {
      expect(c.data.fieldMeta).not.toBe(d.data.fieldMeta);
    }
    // The module-level pack itself is untouched by either copy.
    const source = pack!.graph.nodes.find((node) => (node.data.gates ?? []).length > 0);
    expect(source!.data.gates![0].state).toBe(b!.data.gates![0].state);
  });
  // Handbook 7 gives every playbook a stop rule ("Stop the fast path if ...").
  // A pack that cannot say when its own recommendation failed is not admissible.
  it("requires a stop condition and shows it in the case brief", () => {
    for (const pack of listPacks()) {
      expect(pack.stopCondition, pack.id).toBeTruthy();
      expect(pack.stopCondition.length).toBeGreaterThan(20);
    }
    const schemeless = { ...packById("ap-exception")!, stopCondition: "" };
    const verdict = validatePack(schemeless);
    expect(verdict.ok).toBe(false);
    expect(verdict.errors.join(" ")).toMatch(/stopCondition/);
    // The shortlist can read it from the pack the branch was instantiated from.
    const instantiated = instantiatePack(packById("ap-exception")!);
    expect(instantiated.pack.stopCondition).toContain("unapproved release");
  });
});
