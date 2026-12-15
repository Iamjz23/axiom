import { describe, expect, it } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { simulateRouted } from "../../src/engine/routed.mjs";
import { projectGraph } from "../../src/domain/project";
import { projectRouted } from "../../src/domain/routedProjection";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { StudioMeta } from "../../src/domain/studio";
import type { BoardEdge, BoardNode, CardData } from "../../src/domain/types";
import { diagnose, discoveryQuestion, type XRayKind } from "../../src/domain/xray";

type Changes = Record<string, Partial<CardData>>;
const board = fromGraphPayload(ap.graph as GraphPayload);
const studio: StudioMeta = {
  lens: ap.lens as StudioMeta["lens"], domain_kpis: ap.domain_kpis as StudioMeta["domain_kpis"],
  node_context: ap.node_context, shadow_work: ap.shadow_work as StudioMeta["shadow_work"],
  confidence: ap.confidence as StudioMeta["confidence"],
};

function run(cards: BoardNode[], edges: BoardEdge[], changes: Changes, meta: StudioMeta | null) {
  const nodes = cards.map((n) => ({ ...n, data: { ...n.data, ...changes[n.id] } }));
  const units = nodes.find((n) => n.data.family === "demand")!.data.requestedUnits!;
  const routed = nodes.some((n) => n.data.family === "decision") ? projectRouted(nodes, edges) : null;
  const routedRun = routed?.spec ? { result: simulateRouted(routed.spec) } : null;
  return { nodes, edges, meta, derived: { projection: projectGraph(nodes, edges, units), routed, routedRun } };
}

const serial = (changes: Changes = {}, meta: StudioMeta | null = null) => run(seedNodes, seedEdges, changes, meta);
const routed = (changes: Changes = {}) => run(board.nodes, board.edges, changes, studio);
const rows = (input: ReturnType<typeof run>, kind: XRayKind) => diagnose(input).filter((r) => r.kind === kind);
const first = (input: ReturnType<typeof run>, kind: XRayKind) => rows(input, kind)[0];

describe("automatic diagnostic ledger", () => {
  it("runs six ordered checks, with unique stable ids, and only targets live cards and wires", () => {
    const a = routed();
    const before = JSON.stringify(a);
    const found = diagnose(a);
    expect([...new Set(found.map((r) => r.kind))]).toEqual(["wait", "rework", "switch", "hero", "shadow", "sensitivity"]);
    expect(new Set(found.map((r) => r.id)).size).toBe(found.length);
    expect(found.every((r) => r.title && r.detail && r.question)).toBe(true);
    for (const r of found) {
      expect(r.nodeIds.every((id) => a.nodes.some((n) => id === n.id))).toBe(true);
      expect(r.edgeIds.every((id) => a.edges.some((e) => id === e.id))).toBe(true);
    }
    expect(diagnose({ ...a, nodes: [...a.nodes].reverse(), edges: [...a.edges].reverse() })).toEqual(found);
    expect(JSON.stringify(a)).toBe(before);
  });

  it("supports manually authored questions, with a family-specific fallback on legacy boards", () => {
    const intake = board.nodes.find((n) => n.id === "ap-intake")!;
    expect(discoveryQuestion(intake, studio)).toBe(ap.node_context["ap-intake"].discovery_question);
    expect(discoveryQuestion(intake, null)).toMatch(/work|touch/i);
    expect(discoveryQuestion(seedNodes[0], null)).not.toBe(discoveryQuestion(intake, null));
  });

  it("does not silently substitute a serial run for a malformed split", () => {
    const invalid = routed({ "ap-demand": { requestedUnits: 11 } });
    expect(invalid.derived.routed?.spec).toBeNull();
    for (const kind of ["switch", "sensitivity"] as const) expect(first(invalid, kind).status).toBe("unknown");
  });

  it("withholds scenario conclusions on disputed work inputs, not on unrelated price gaps", () => {
    const sample = routed({ "ap-standard": { provenance: { activeSeconds: "disputed" } },
      "ap-reviewer": { availableSeconds: 1200 } });
    expect(first(sample, "switch").status).toBe("unknown");
    expect(first(sample, "sensitivity").status).toBe("unknown");
    const price = routed({ "ap-demand": { provenance: { unitPriceCents: "disputed" } },
      "ap-reviewer": { availableSeconds: 1200 } });
    expect(first(price, "switch").status).toBe("flag");
    expect(first(price, "sensitivity").status).toBe("flag");
  });
});

describe("queue, touch and actual input basis", () => {
  it.each([[599, "clear"], [600, "flag"], [601, "flag"], [0, "clear"]] as const)(
    "compares %i seconds against 60 without rounding", (queueWaitSeconds, status) => {
      const input = serial({ print: { queueWaitSeconds, activeSeconds: 60, setupSeconds: 720 } });
      const wait = first(input, "wait");
      expect(wait).toMatchObject({ status, basis: "assumed", nodeIds: ["print"], edgeIds: ["flow-demand-print"] });
      expect(wait.detail).toContain(String(queueWaitSeconds));
      expect(wait.detail).toContain("60");
      // It is not occupied work: both original engine inputs and outputs are unchanged.
      expect(input.derived.projection).toEqual(serial({ print: { activeSeconds: 60, setupSeconds: 720 } }).derived.projection);
    },
  );

  it("does not infer queues from elapsed days, charged work, or AP deferrals", () => {
    expect(first(serial({ demand: { elapsedDays: 90 } }), "wait").status).toBe("unknown");
    expect(first(routed(), "wait").status).toBe("unknown");
    expect(first(serial({ print: { queueWaitSeconds: 640, activeSeconds: 0 } }), "wait").status).toBe("unknown");
    expect(first(serial({ print: { queueWaitSeconds: null } }), "wait").status).toBe("unknown");
  });

  it("distinguishes quoted from declared observations and downgrades modified values", () => {
    const provenance = { queueWaitSeconds: "observed", activeSeconds: "observed" } as const;
    const sample = { print: { queueWaitSeconds: 7200, provenance } };
    expect(first(serial(sample), "wait").basis).toBe("observed");
    const quote = { kind: "quoted", source_id: "private-id", source_label: "private-source" } as const;
    const meta = { ...studio, confidence: { print: { queueWaitSeconds: quote, activeSeconds: quote } } };
    const quoted = first(serial(sample, meta), "wait");
    expect(quoted.basis).toBe("quoted");
    expect(JSON.stringify(quoted)).not.toContain("private");
    expect(first(serial(sample, { ...meta, confidence: { print: { queueWaitSeconds: quote,
      activeSeconds: { kind: "base_rate", modified: true } } } }), "wait").basis).toBe("assumed");
    expect(first(serial({ print: { queueWaitSeconds: 7200,
      provenance: { ...provenance, activeSeconds: "disputed" } } }, meta), "wait").status).toBe("unknown");
  });
});

describe("rework, declared gate ownership and shadow work", () => {
  it("surfaces repeats as a lead to investigate, not proof that a missing field caused one", () => {
    const lead = first(serial({ print: { reworkBps: 1250 } }), "rework");
    expect(lead).toMatchObject({ status: "flag", basis: "assumed", edgeIds: ["flow-demand-print"] });
    expect(lead.detail).toContain("12.5%");
    expect(lead.question).toMatch(/field|missing/i);
    expect(first(serial(), "rework").status).toBe("clear");
    expect(first(serial({ print: { reworkBps: null } }), "rework").status).toBe("unknown");
  });

  it("never equates missing classification, exception or hold with rework", () => {
    const held = routed({ "ap-split": { missingCases: 2, exceptionCases: 0 } });
    expect(held.derived.routedRun?.result.ledger.held).toBe(2);
    expect(first(held, "rework").status).toBe("unknown");
  });

  it("groups duplicated gate IDs, ignores empty reviewers and never exposes names", () => {
    const gate = { id: "authority", reviewer: "Private Person", state: "pass" } as const;
    expect(first(serial(), "hero").status).toBe("unknown");
    const sample = serial({ print: { gates: [gate] }, demand: { gates: [{ ...gate, reviewer: " private person " }] } });
    const hero = rows(sample, "hero");
    expect(hero).toHaveLength(1);
    expect(hero[0]).toMatchObject({ status: "flag", nodeIds: ["demand", "print"] });
    expect(hero[0].detail).toMatch(/recorded|listed/i);
    expect(JSON.stringify(hero)).not.toMatch(/private person/i);
    const two = serial({ print: { gates: [gate] }, demand: { gates: [{ ...gate, reviewer: "Different" }] } });
    expect(first(two, "hero").status).not.toBe("flag");
  });

  it("marks the actual exception authority as a risk even when ordinary work still moves", () => {
    const before = routed({ "ap-split": { holdGate: "approval" },
      "ap-exception": { gates: [{ id: "approval", reviewer: "Controller", state: "unknown" }] } });
    expect(first(before, "hero")).toMatchObject({ status: "flag", nodeIds: ["ap-exception"] });
  });

  it("uses only valid linked shadow-work hypotheses, never inferred text or rates", () => {
    const input = routed();
    const shadow = rows(input, "shadow");
    expect(shadow).toHaveLength(2);
    expect(shadow.every((r) => r.basis === "assumed" && r.status === "flag")).toBe(true);
    expect(shadow.find((r) => r.nodeIds.includes("ap-intake"))?.detail).toContain("Manual PO re-key");
    expect(first(serial({ print: { failure: "Manual PO re-key" } }), "shadow").status).toBe("unknown");
    expect(first({ ...input, meta: { ...studio, shadow_work: [{ ...studio.shadow_work[0], node_id: "gone" }] } },
      "shadow").status).toBe("unknown");
  });
});

describe("shared pool context-switch exposure", () => {
  it("uses touch per arm not weekly totals, including only actual path and pool wires", () => {
    const risk = first(routed(), "switch");
    expect(risk).toMatchObject({ status: "flag", basis: "modeled" });
    expect(risk.nodeIds).toEqual(expect.arrayContaining(["ap-reviewer", "ap-standard", "ap-exception"]));
    expect(risk.edgeIds).toEqual(expect.arrayContaining(["ap-split-standard", "ap-split-exception"]));
    expect(risk.detail).toMatch(/60 s.*360 s/);
    expect(risk.detail).not.toMatch(/minutes lost|saved|dollars/i);
    expect(first(routed({ "ap-exception": { activeSeconds: 60 } }), "switch").status).toBe("clear");
  });

  it("does not mistake intake, a pre-review hold or uncertainty for a charged review", () => {
    const changes = { "ap-split": { holdGate: "approval" },
      "ap-exception": { gates: [{ id: "approval", state: "unknown" as const }] } };
    const before = routed(changes);
    expect(first(before, "switch").status).not.toBe("flag");
    const after = routed({ ...changes, "ap-split": { holdGate: "approval", holdPlacement: "after_exception" } });
    expect(first(after, "switch").status).toBe("flag");
    expect(first(routed({ "ap-reviewer": { availableSeconds: null } }), "switch").status).toBe("unknown");
    const wires = board.edges.map((edge) => edge.relation === "uses_resource" && edge.target === "ap-intake"
      ? { ...edge, source: "ap-reviewer" } : edge);
    const shared = run(board.nodes, wires, { ...changes, "ap-intake": { resourceId: "reviewer", rateCentsPerHour: 3800 },
      "ap-reviewer": { availableSeconds: 2400 } }, studio);
    expect(shared.derived.routedRun?.result.ledger.held).toBe(2);
    expect(first(shared, "switch").status).not.toBe("flag");
  });

  it("does not flag separate pools, even if both paths share intake", () => {
    const edges = board.edges.map((edge) => edge.relation === "uses_resource" && edge.target === "ap-exception"
      ? { ...edge, source: "ap-clerk" } : edge);
    const separate = run(board.nodes, edges, {
      "ap-exception": { resourceId: "clerk", rateCentsPerHour: 2200 },
      "ap-clerk": { availableSeconds: 2200 },
    }, studio);
    expect(separate.derived.routedRun?.result.ledger.completed).toBe(10);
    expect(first(separate, "switch").status).toBe("clear");
  });

  it("maps merged tails to real IDs without confusing a synthetic arm suffix for a real node", () => {
    const send: BoardNode = { id: "send", type: "card", position: { x: 1300, y: 0 },
      data: { family: "process", title: "Send", activeSeconds: 5, resourceId: "reviewer", rateCentsPerHour: 3800 } };
    const edges = board.edges.map((e) => e.target === "ap-outcome" ? { ...e, target: "send" } : e);
    edges.push({ id: "end", source: "send", target: "ap-outcome", sourceHandle: "volume_out",
      targetHandle: "volume_in", relation: "flows_to" });
    const joined = run([...board.nodes, send], edges, { "ap-reviewer": { availableSeconds: 1250 } }, studio);
    const flag = first(joined, "switch");
    expect(flag.status).toBe("flag");
    expect(flag.detail).toMatch(/65 s.*365 s/);
    expect(flag.nodeIds).toContain("send");
    expect(JSON.stringify(flag)).not.toContain("__");

    // The exception arm is charged for review, but no exception can reach
    // the shared final operation with enough seconds to perform it.
    const short = run([...board.nodes, send], edges, { "ap-reviewer": { availableSeconds: 880 } }, studio);
    expect(short.derived.routedRun?.result.ledger.completed).toBe(8);
    expect(first(short, "switch").edgeIds).not.toContain("ap-exception-outcome");
  });
});

describe("bounded same-cohort sensitivity", () => {
  it("uses the real serial engine at an exact fit, not a rounded percent or monetary proxy", () => {
    const exact = first(serial({ "operator-pool": { availableSeconds: 4320 } }), "sensitivity");
    expect(exact).toMatchObject({ status: "flag", basis: "modeled", nodeIds: ["operator-pool"], edgeIds: ["pool-print"] });
    expect(exact.detail).toMatch(/4320.*4104.*6.*5/);
    expect(first(serial(), "sensitivity").status).toBe("clear");
    expect(first(serial({ print: { activeSeconds: 3 }, "operator-pool": { availableSeconds: 18 } }),
      "sensitivity").status).toBe("unknown");
  });

  it("does not label an already short, uncertain, empty or gate-held week as resilient", () => {
    expect(first(routed(), "sensitivity").status).toBe("unknown");
    expect(first(routed({ "ap-reviewer": { availableSeconds: null } }), "sensitivity").status).toBe("unknown");
    expect(first(serial({ demand: { requestedUnits: 0 } }), "sensitivity").status).toBe("unknown");
    expect(first(serial({ print: { gates: [{ id: "proof_approved", state: "fail" }] } }),
      "sensitivity").status).toBe("unknown");
  });

  it("shows the measured before and after and updates on the live capacity change", () => {
    const exact = routed({ "ap-reviewer": { availableSeconds: 1200 } });
    const flag = first(exact, "sensitivity");
    expect(flag.status).toBe("flag");
    expect(flag.detail).toMatch(/1200.*1140.*10.*9/);
    expect(first(routed({ "ap-reviewer": { availableSeconds: 2280 } }), "sensitivity").status).toBe("clear");
  });

  it("preserves observed cohort order, source and IDs; emits no case data", () => {
    const observedCases = Array.from({ length: 10 }, (_, i) => ({
      id: "private-case-" + i, route: i < 2 ? "exception" as const : "standard" as const, source: "secret-source",
    }));
    const input = routed({ "ap-split": { order: "observed", observedCases },
      "ap-reviewer": { availableSeconds: 1200 } });
    const before = JSON.stringify(input);
    const ledger = diagnose(input);
    expect(ledger.find((r) => r.kind === "sensitivity")?.status).toBe("flag");
    expect(JSON.stringify(ledger)).not.toMatch(/private-case|secret-source/);
    expect(JSON.stringify(input)).toEqual(before);
  });
});

import { xrayConsequence } from "../../src/domain/xray";

describe("local X-Ray consequences", () => {
  for(const kind of ["wait","rework","switch","hero","shadow","sensitivity"] as const) {
    it(kind+": each typed display state is distinct, and an unresolved observation asks a question", () => {
      const messages=(["flag","clear","unknown"] as const).map(status=>xrayConsequence(kind,status));
      expect(messages.every(message=>message.trim().length>0)).toBe(true);
      expect(new Set(messages).size).toBe(3);
      expect(messages[2]).toMatch(/\?$/);
    });
  }
  it("does not manufacture reviewer coverage or nonexistence of unrecorded work", () => {
    const noFacts=serial({print:{gates:[]}});
    expect(first(noFacts,"hero").status).toBe("unknown");
    expect(first(noFacts,"shadow").status).toBe("unknown");
    for(const f of diagnose(noFacts).filter(x=>x.status==="unknown")) expect(f.question.trim()).not.toBe("");
  });
});
