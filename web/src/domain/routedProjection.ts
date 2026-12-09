import type { RoutedSpec, RoutedStep } from "../engine/routed.mjs";
import type { BoardEdge, BoardNode } from "./types";
import { resolveVariableCost } from "./variableCost";
import type { Diagnostic } from "./project";

/**
 * Compile a schema-2 board into the routed plan (handbook M3.3).
 *
 * One demand, one binary decision, two arms, optional intake and one outcome
 * boundary. The compiler names what it cannot compile; it never invents a route,
 * a case count or a capacity. The plan itself is validated by the engine, so the
 * two boundaries agree on what is admissible.
 */
export type RoutedCompilation = {
  spec: RoutedSpec | null;
  diagnostics: Diagnostic[];
  /** The old route's per-case time, when the split carries it. */
  baselineSeconds: number | null;
};

export function hasDecisionCard(nodes: BoardNode[]): boolean {
  return nodes.some((node) => node.data.family === "decision");
}

export function projectRouted(nodes: BoardNode[], edges: BoardEdge[]): RoutedCompilation {
  const diagnostics: Diagnostic[] = [];
  const fail = (code: string, message: string): RoutedCompilation => {
    diagnostics.push({ severity: "error", code, message });
    return { spec: null, diagnostics, baselineSeconds: null };
  };
  const note = (code: string, message: string) => {
    diagnostics.push({ severity: "note", code, message });
  };

  const decisions = nodes.filter((node) => node.data.family === "decision");
  if (decisions.length === 0) return fail("missing_decision", "Add one split card to route cases.");
  if (decisions.length > 1) {
    return fail("multiple_decisions", "This version models one split per week; remove the extra split.");
  }
  const decision = decisions[0];
  const demand = nodes.find((node) => node.data.family === "demand");
  const economics = nodes.find((node) => node.data.family === "economics");
  if (!demand) return fail("missing_demand", "A routed week needs one demand card.");
  if (!economics) return fail("missing_economics", "A routed week needs one outcome boundary.");

  const standardCases = decision.data.standardCases;
  const exceptionCases = decision.data.exceptionCases;
  if (typeof standardCases !== "number" || typeof exceptionCases !== "number") {
    return fail(
      "missing_counts",
      "The split needs whole counts for both arms: how many cases take the standard arm and how many take the exception arm.",
    );
  }
  const total = standardCases + exceptionCases;
  if (typeof demand.data.requestedUnits === "number" && demand.data.requestedUnits !== total) {
    return fail(
      "count_mismatch",
      "The split's " +
        standardCases +
        " + " +
        exceptionCases +
        " cases do not add up to the " +
        demand.data.requestedUnits +
        " requested.",
    );
  }

  const flowEdges = edges.filter((edge) => edge.relation === "flows_to");
  const incoming = (id: string) => flowEdges.filter((edge) => edge.target === id);
  const outgoing = (id: string, handle?: string) =>
    flowEdges.filter(
      (edge) => edge.source === id && (handle === undefined || edge.sourceHandle === handle),
    );

  const intoDecision = incoming(decision.id);
  if (intoDecision.length !== 1) {
    return fail(
      "missing_entry",
      "The split needs exactly one incoming volume wire from demand or an intake step.",
    );
  }
  let intake: { poolId: string; seconds: number } | null = null;
  const entry = nodes.find((node) => node.id === intoDecision[0].source);
  if (entry && entry.data.family === "process") {
    const step = compileStep(entry, "intake", diagnostics);
    if (!step) return { spec: null, diagnostics, baselineSeconds: null };
    if (outgoing(entry.id).length !== 1) {
      return fail("intake_branches", "The intake step must feed only the split.");
    }
    intake = { poolId: step.poolId, seconds: step.seconds };
  } else if (!entry || entry.data.family !== "demand") {
    return fail("missing_entry", "The split must be fed by the demand card or an intake process.");
  }

  const compileArm = (port: "standard_out" | "exception_out", label: string) => {
    const wires = outgoing(decision.id, port);
    if (wires.length !== 1) {
      return { steps: null as RoutedStep[] | null, end: null as string | null, last: null as BoardNode | null };
    }
    const steps: RoutedStep[] = [];
    let current = wires[0].target;
    let last: BoardNode | null = null;
    const visited = new Set<string>();
    while (true) {
      if (visited.has(current)) {
        fail("arm_cycle", "The " + label + " arm loops back on itself.");
        return { steps: null, end: null, last: null };
      }
      visited.add(current);
      const node = nodes.find((candidate) => candidate.id === current);
      if (!node) {
        fail("arm_missing_card", "The " + label + " arm points at a card that is gone.");
        return { steps: null, end: null, last: null };
      }
      if (node.data.family === "economics") return { steps, end: node.id, last };
      if (node.data.family === "decision") {
        fail("nested_decision", "A split inside an arm is outside this version's contract.");
        return { steps: null, end: null, last: null };
      }
      if (node.data.family !== "process") {
        fail(
          "arm_not_process",
          "The " + label + " arm passes through a card that is not a process step.",
        );
        return { steps: null, end: null, last: null };
      }
      const step = compileStep(node, label, diagnostics);
      if (!step) return { steps: null, end: null, last: null };
      steps.push(step);
      last = node;
      const next = outgoing(node.id, "volume_out");
      if (next.length !== 1) {
        fail("arm_broken", "Every step must send its volume to exactly one next card.");
        return { steps: null, end: null, last: null };
      }
      current = next[0].target;
    }
  };

  const standard = compileArm("standard_out", "standard");
  if (!standard.steps) {
    return fail(
      "missing_standard_arm",
      "The standard arm needs one wire from standard_out and a path to the outcome.",
    );
  }
  const exception = compileArm("exception_out", "exception");
  if (!exception.steps) {
    return fail(
      "missing_exception_arm",
      "The exception arm needs one wire from exception_out and a path to the outcome.",
    );
  }
  const standardIds = new Set(standard.steps.map((step) => step.id));
  const shared = exception.steps.filter((step) => standardIds.has(step.id));
  if (shared.length > 0) {
    return fail(
      "shared_step",
      "A step sits on both arms. This version models one route per case; give each arm its own step.",
    );
  }

  const pools = [] as RoutedSpec["pools"];
  for (const node of nodes) {
    if (node.data.family !== "constraint") continue;
    const id = node.data.resourceId ?? node.id;
    pools.push({
      id,
      availableSeconds:
        typeof node.data.availableSeconds === "number" ? node.data.availableSeconds : null,
      rateCentsPerHour: 0,
    });
  }
  const armProcesses = [
    ...standard.steps.map((step) => nodes.find((node) => node.id === step.id)!),
    ...exception.steps.map((step) => nodes.find((node) => node.id === step.id)!),
  ];
  const allProcesses = [
    ...armProcesses,
    ...(intake && entry ? [entry] : []),
  ];
  const rates = new Map<string, number | null>();
  for (const process of allProcesses) {
    const poolId = process.data.resourceId ?? "";
    const rate = typeof process.data.rateCentsPerHour === "number" ? process.data.rateCentsPerHour : 0;
    const known = rates.get(poolId);
    if (known === undefined) rates.set(poolId, rate);
    else if (known !== rate) rates.set(poolId, null);
  }
  for (const pool of pools) {
    const rate = rates.get(pool.id);
    pool.rateCentsPerHour = rate === undefined ? 0 : rate;
    if (rate === null) {
      note("rate_conflict", "Two steps charge different rates for one pool; its cost is unknown.");
    }
  }
  const poolIds = new Set(pools.map((pool) => pool.id));
  for (const step of [...standard.steps, ...exception.steps]) {
    if (!poolIds.has(step.poolId)) {
      return fail("missing_pool", "A step draws on a pool with no capacity card.");
    }
  }
  if (intake && !poolIds.has(intake.poolId)) {
    return fail("missing_pool", "The intake step draws on a pool with no capacity card.");
  }

  const gateStates = new Map<string, "pass" | "fail" | "unknown">();
  for (const node of nodes) {
    for (const gate of node.data.gates ?? []) {
      const existing = gateStates.get(gate.id);
      if (!existing) {
        gateStates.set(gate.id, gate.state);
      } else if (existing !== gate.state && (existing !== "unknown" || gate.state !== "unknown")) {
        gateStates.set(gate.id, "unknown");
        note("gate_conflict", "One gate is recorded twice with different states; it is unknown.");
      }
    }
  }
  let hold: RoutedSpec["hold"] = null;
  if (decision.data.holdGate) {
    if (!gateStates.has(decision.data.holdGate)) {
      return fail(
        "hold_gate_unknown",
        "The split holds on a gate that no card records. Record it before routing.",
      );
    }
    hold = {
      gateId: decision.data.holdGate,
      placement: decision.data.holdPlacement ?? "before_exception",
      reason: decision.data.missing === "hold" ? "evidence missing" : "authority missing",
    };
  }

  const variable = resolveVariableCost(economics.data);
  if (variable.diagnostic) {
    note(
      variable.basis === "legacy_unspecified" ? "variable_cost_legacy" : "variable_cost_inconsistent",
      variable.diagnostic,
    );
  }

  const spec: RoutedSpec = {
    currency: economics.data.currency === "USD" ? "USD" : "CAD",
    requestedUnits: total,
    unitPriceCents:
      typeof demand.data.unitPriceCents === "number" ? demand.data.unitPriceCents : null,
    fixedWeeklyCents:
      typeof economics.data.fixedWeeklyCents === "number" ? economics.data.fixedWeeklyCents : null,
    variableCentsPerUnit: variable.engineValue,
    pools,
    intake,
    arms: { standard: standard.steps, exception: exception.steps },
    cases: { standard: standardCases, exception: exceptionCases },
    order: "standard_first",
    gates: [...gateStates.entries()].map(([id, state]) => ({ id, state })),
    hold,
  };
  return { spec, diagnostics, baselineSeconds: decision.data.baselineSeconds ?? null };
}

function compileStep(
  node: BoardNode,
  arm: string,
  diagnostics: Diagnostic[],
): RoutedStep | null {
  const data = node.data;
  if (!data.resourceId) {
    diagnostics.push({
      severity: "error",
      code: "missing_pool",
      message: "A step on the " + arm + " arm needs a capacity card.",
    });
    return null;
  }
  if (typeof data.activeSeconds !== "number" || data.activeSeconds <= 0) {
    diagnostics.push({
      severity: "error",
      code: "missing_time",
      message: "A step on the " + arm + " arm needs a positive active time.",
    });
    return null;
  }
  if ((data.batchSize ?? 1) !== 1) {
    diagnostics.push({
      severity: "error",
      code: "unsupported_batch",
      message: "A step uses a batch size; routed-week/1 handles one case at a time.",
    });
    return null;
  }
  if ((data.setupSeconds ?? 0) > 0) {
    diagnostics.push({
      severity: "error",
      code: "unsupported_setup",
      message: "A step uses a batch setup; routed-week/1 has no batch setup.",
    });
    return null;
  }
  if ((data.reworkBps ?? 0) > 0) {
    diagnostics.push({
      severity: "error",
      code: "unsupported_rework",
      message: "A step records rework; routed-week/1 charges each case once per step.",
    });
    return null;
  }
  return {
    id: node.id,
    title: data.title,
    poolId: data.resourceId,
    seconds: data.activeSeconds,
  };
}