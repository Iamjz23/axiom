import { compileRouted } from "../engine/routed.mjs";
import type { RoutedSpec, RoutedStep } from "../engine/routed.mjs";
import type { BoardEdge, BoardNode } from "./types";
import { gateSourceId } from "./gateSource";
import { resolveVariableCost } from "./variableCost";
import type { Diagnostic } from "./project";

/**
 * The routed engine's per-step ceiling (`routed.mjs`: one day of active time). The
 * API accepts a card with up to 10^9 active seconds (`graph.py`), so the compiler
 * has to name a step above this instead of handing the engine a spec it throws on
 * (R1-2): a thrown error here was a screen crash and a replay exit 1 (503 retry)
 * for an input no retry can fix.
 */
export const ROUTED_MAX_STEP_SECONDS = 86_400;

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

/**
 * The class counts the split records (standard, exception, missing), read the way
 * the API resolves a routed case set (`store.resolve_run_terms`): whole counts
 * from the decision card, whether or not the rest of the board compiles. Null
 * when the split does not carry whole counts for both arms. A board the engine
 * cannot compute still freezes (as an undetermined run), and its case set must be
 * these counts, not a requested volume (R1-16).
 */
export function routedSpecCounts(
  cases: RoutedSpec["cases"],
): { standard: number; exception: number; missing: number } {
  if (Array.isArray(cases)) {
    let standard = 0;
    let exception = 0;
    let missing = 0;
    for (const item of cases) {
      if (item.route === "standard") standard += 1;
      else if (item.route === "exception") exception += 1;
      else missing += 1;
    }
    return { standard, exception, missing };
  }
  return {
    standard: cases.standard,
    exception: cases.exception,
    missing: cases.missing ?? 0,
  };
}

export function routedCaseCounts(nodes: BoardNode[]): [number, number, number] | null {
  const decision = nodes.find((node) => node.data.family === "decision");
  if (!decision) return null;
  if (Array.isArray(decision.data.observedCases) && decision.data.observedCases.length > 0) {
    let std = 0;
    let exc = 0;
    let miss = 0;
    for (const item of decision.data.observedCases) {
      if (item.route === "standard") std += 1;
      else if (item.route === "exception") exc += 1;
      else miss += 1;
    }
    return [std, exc, miss];
  }
  const counts = [
    decision.data.standardCases,
    decision.data.exceptionCases,
    decision.data.missingCases ?? 0,
  ];
  return counts.every(
    (count) => typeof count === "number" && Number.isInteger(count) && count >= 0,
  )
    ? (counts as [number, number, number])
    : null;
}

export function projectRouted(nodes: BoardNode[], edges: BoardEdge[]): RoutedCompilation {
  return compileBoard(nodes, edges, "current");
}

/** Local runner only: diagnose an exact pre-/6 receipt, never a live result. */
export function archivedWindowProjection(nodes: BoardNode[], edges: BoardEdge[]): RoutedCompilation {
  return compileBoard(nodes, edges, "recorded-gates-only");
}

function compileBoard(
  nodes: BoardNode[], edges: BoardEdge[], policy: "current" | "recorded-gates-only",
): RoutedCompilation {
  const diagnostics: Diagnostic[] = [];
  const fail = (code: string, message: string): RoutedCompilation => {
    diagnostics.push({ severity: "error", code, message });
    return { spec: null, diagnostics, baselineSeconds: null };
  };
  const seenNotes = new Set<string>();
  const note = (code: string, message: string) => {
    const key = `${code}:${message}`;
    if (seenNotes.has(key)) return;
    seenNotes.add(key);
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
  if (nodes.filter((node) => node.data.family === "demand").length > 1) {
    return fail("multiple_demands", "A routed week starts at exactly one demand card.");
  }
  if (nodes.filter((node) => node.data.family === "economics").length > 1) {
    return fail("multiple_outcomes", "Both arms must end at the same, single outcome card.");
  }

  const observedCases = Array.isArray(decision.data.observedCases) && decision.data.observedCases.length > 0
    ? decision.data.observedCases
    : null;
  let standardCases = decision.data.standardCases;
  let exceptionCases = decision.data.exceptionCases;
  let missingCases = decision.data.missingCases ?? 0;
  if (observedCases) {
    standardCases = observedCases.filter((item) => item.route === "standard").length;
    exceptionCases = observedCases.filter((item) => item.route === "exception").length;
    missingCases = observedCases.filter((item) => item.route === "unknown").length;
  } else if (typeof standardCases !== "number" || typeof exceptionCases !== "number") {
    return fail(
      "missing_counts",
      "The split needs whole counts for both arms: how many cases take the standard arm and how many take the exception arm.",
    );
  }
  if (typeof missingCases !== "number" || !Number.isInteger(missingCases) || missingCases < 0) {
    return fail("missing_counts", "The number of cases with a missing attribute must be a whole count.");
  }
  if (missingCases > 0 && !decision.data.missing) {
    return fail(
      "missing_disposition",
      missingCases +
        " case(s) have no triage attribute. Choose what the split does with them (hold, or the exception arm); " +
        "a missing case is never silently standard.",
    );
  }
  const total = standardCases + exceptionCases + missingCases;
  if (typeof demand.data.requestedUnits === "number" && demand.data.requestedUnits !== total) {
    return fail(
      "count_mismatch",
      "The split's " +
        standardCases +
        " + " +
        exceptionCases +
        (missingCases > 0 ? " + " + missingCases + " missing" : "") +
        " cases do not add up to the " +
        demand.data.requestedUnits +
        " requested.",
    );
  }

  const nodeById = new Map<string, BoardNode>();
  for (const node of nodes) {
    if (nodeById.has(node.id)) return fail("duplicate_card", "Two cards have the same id: " + node.id);
    nodeById.set(node.id, node);
  }

  const wiredPool = new Map<string, string>();
  const incomingByTarget = new Map<string, BoardEdge[]>();
  const outgoingBySource = new Map<string, BoardEdge[]>();
  for (const edge of edges) {
    if (edge.relation === "uses_resource") {
      const source = nodeById.get(edge.source);
      if (!source || source.data.family !== "constraint" || nodeById.get(edge.target)?.data.family !== "process") {
        return fail("invalid_resource_wire", "Wire " + edge.id + " must connect a capacity card to a process.");
      }
      if (wiredPool.has(edge.target)) {
        return fail("multiple_resource_wires", edge.target + " has two resource wires. Keep one capacity card per step.");
      }
      wiredPool.set(edge.target, source.data.resourceId ?? source.id);
    } else if (edge.relation === "flows_to") {
      let inc = incomingByTarget.get(edge.target);
      if (!inc) {
        inc = [];
        incomingByTarget.set(edge.target, inc);
      }
      inc.push(edge);
      let out = outgoingBySource.get(edge.source);
      if (!out) {
        out = [];
        outgoingBySource.set(edge.source, out);
      }
      out.push(edge);
    }
  }
  const resolvePool = (node: BoardNode, arm: string): string | null => {
    const fieldPool = node.data.resourceId ?? "";
    const wirePool = wiredPool.get(node.id);
    if (wirePool && fieldPool && wirePool !== fieldPool) {
      note(
        "resource_mismatch",
        `“${node.data.title}” is wired to “${wirePool}” while its pool field says “${fieldPool}”; using “${fieldPool}”.`,
      );
    }
    const resolved = fieldPool || wirePool;
    if (!resolved) {
      diagnostics.push({
        severity: "error",
        code: "missing_pool",
        message: "A step on the " + arm + " arm needs a capacity card.",
      });
      return null;
    }
    if (!wirePool && fieldPool) {
      note(
        "missing_resource_wire",
        `“${node.data.title}” has no resource wire; the pool field “${fieldPool}” is used.`,
      );
    }
    return resolved;
  };

  const incoming = (id: string) => incomingByTarget.get(id) ?? [];
  const outgoing = (id: string, handle?: string) => {
    const list = outgoingBySource.get(id) ?? [];
    return handle === undefined ? list : list.filter((edge) => edge.sourceHandle === handle);
  };

  const intoDecision = incoming(decision.id);
  if (intoDecision.length !== 1) {
    return fail(
      "missing_entry",
      "The split needs exactly one incoming volume wire from demand or an intake step.",
    );
  }
  let intake: { poolId: string; seconds: number } | null = null;
  const entry = nodeById.get(intoDecision[0].source);
  if (entry && entry.data.family === "process") {
    const poolId = resolvePool(entry, "intake");
    if (!poolId) return { spec: null, diagnostics, baselineSeconds: null };
    const step = compileStep(entry, poolId, "intake", diagnostics);
    if (!step) return { spec: null, diagnostics, baselineSeconds: null };
    if (outgoing(entry.id).length !== 1) {
      return fail("intake_branches", "The intake step must feed only the split.");
    }
    intake = { poolId: step.poolId, seconds: step.seconds };
  } else if (!entry || entry.data.family !== "demand") {
    return fail("missing_entry", "The split must be fed by the demand card or an intake process.");
  }
  const start = outgoing(demand.id);
  if (
    incoming(demand.id).length !== 0 || start.length !== 1 ||
    start[0].target !== (intake ? entry.id : decision.id) ||
    (intake && incoming(entry.id).length !== 1)
  ) {
    return fail(
      "invalid_entry_path",
      "Connect " + demand.id + ".volume_out directly to the split or through one intake step (" + entry.id + ").",
    );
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
      const node = nodeById.get(current);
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
      const poolId = resolvePool(node, label);
      if (!poolId) return { steps: null, end: null, last: null };
      const step = compileStep(node, poolId, label, diagnostics);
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
  // Optional downstream reunion step(s) before economics (§4 L288): if both arms
  // share an identical trailing suffix leading directly to the outcome, suffix-tag
  // each arm's step id so routed.mjs charges the shared pool once per case on
  // each arm without colliding on step id; any non-suffix sharing stays refused.
  // Account for every executable wire. A disconnected sketch can be saved,
  // but an extra branch or an uncharged path must not enter a verified total.
  const routedIds = new Set([
    demand.id, entry.id, decision.id,
    ...standard.steps.map((step) => step.id),
    ...exception.steps.map((step) => step.id),
  ]);
  const stray = edges.find((wire) => wire.relation === "flows_to" && (
    !routedIds.has(wire.source) || wire.targetHandle !== "volume_in" ||
    (wire.source === decision.id
      ? wire.sourceHandle !== "standard_out" && wire.sourceHandle !== "exception_out"
      : wire.sourceHandle !== "volume_out")
  ));
  if (stray) {
    return fail("unsupported_path", "Remove the unsupported volume wire at " + stray.source + "." + stray.sourceHandle + ".");
  }
  const standardIds = new Set(standard.steps.map((step) => step.id));
  const shared = exception.steps.filter((step) => standardIds.has(step.id));
  let standardSteps = standard.steps;
  let exceptionSteps = exception.steps;
  if (shared.length > 0) {
    const suffixCount = shared.length;
    const stdTail = standard.steps.slice(-suffixCount).map((s) => s.id);
    const excTail = exception.steps.slice(-suffixCount).map((s) => s.id);
    const isContiguousSuffix =
      stdTail.length === excTail.length && stdTail.every((id, idx) => id === excTail[idx]);
    if (!isContiguousSuffix) {
      return fail(
        "shared_step",
        "A step sits on both arms before they reunite. Reunite only in a shared trailing step leading to the outcome.",
      );
    }
    const tailIds = new Set(stdTail);
    standardSteps = standard.steps.map((step) =>
      tailIds.has(step.id) ? { ...step, id: `${step.id}__standard` } : step,
    );
    exceptionSteps = exception.steps.map((step) =>
      tailIds.has(step.id) ? { ...step, id: `${step.id}__exception` } : step,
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
      // Unknown until a step on the pool records a rate; never defaulted to free.
      rateCentsPerHour: null,
    });
  }
  // Sorted by id so the result depends on the graph, never on card or wire order.
  pools.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const seenProcIds = new Set<string>();
  const allProcesses: BoardNode[] = [];
  for (const process of [
    ...standard.steps.map((step) => nodeById.get(step.id)!),
    ...exception.steps.map((step) => nodeById.get(step.id)!),
    ...(intake && entry ? [entry] : []),
  ]) {
    if (!seenProcIds.has(process.id)) {
      seenProcIds.add(process.id);
      allProcesses.push(process);
    }
  }
  // A pool's rate is known only when every step on it records the same rate. An
  // unrecorded rate stays unknown (null), so the engine withholds the cost instead
  // of reporting the pool as free; an explicit 0 is a known zero.
  const rates = new Map<string, number | null>();
  const unrecorded = new Set<string>();
  const conflicting = new Set<string>();
  for (const process of allProcesses) {
    const poolId = process.data.resourceId || wiredPool.get(process.id) || "";
    const rate = typeof process.data.rateCentsPerHour === "number" ? process.data.rateCentsPerHour : null;
    if (rate === null) unrecorded.add(poolId);
    const known = rates.get(poolId);
    if (known === undefined) rates.set(poolId, rate);
    else if (known !== rate) {
      if (known !== null && rate !== null) conflicting.add(poolId);
      rates.set(poolId, null);
    }
  }
  for (const pool of pools) {
    pool.rateCentsPerHour = rates.get(pool.id) ?? null;
    if (conflicting.has(pool.id)) {
      note(
        "rate_conflict",
        "Two steps charge different rates for pool " + pool.id + "; its cost is unknown.",
      );
    } else if (unrecorded.has(pool.id)) {
      note(
        "rate_missing",
        "A step on pool " + pool.id + " records no labour rate; its cost is unknown, not zero.",
      );
    }
  }
  const poolIds = new Set(pools.map((pool) => pool.id));
  for (const step of [...standardSteps, ...exceptionSteps]) {
    if (!poolIds.has(step.poolId)) {
      return fail("missing_pool", "A step draws on a pool with no capacity card.");
    }
  }
  if (intake && !poolIds.has(intake.poolId)) {
    return fail("missing_pool", "The intake step draws on a pool with no capacity card.");
  }

  // A gate id may sit on several cards. The merge is the serial projection's rule,
  // conservative and independent of card order: fail beats unknown beats pass. A
  // recorded refusal must never soften into "unknown" (and a refusal on one card
  // must not be hidden by an approval on another).
  const GATE_RANK = { pass: 0, unknown: 1, fail: 2 } as const;
  const gateStates = new Map<string, "pass" | "fail" | "unknown">();
  const gateOwners = new Map<string, string[]>();
  const gateSources = new Map<string, Array<{ state: string; sourceId: string }>>();
  for (const node of nodes) {
    for (const gate of node.data.gates ?? []) {
      gateSources.set(gate.id, [
        ...(gateSources.get(gate.id) ?? []),
        { state: gate.state, sourceId: gateSourceId(gate) },
      ]);
      const prior = gateStates.get(gate.id);
      if (prior === undefined) {
        gateStates.set(gate.id, gate.state);
        gateOwners.set(gate.id, [node.data.title]);
        continue;
      }
      const owners = gateOwners.get(gate.id) ?? [];
      if (!owners.includes(node.data.title)) owners.push(node.data.title);
      gateOwners.set(gate.id, owners);
      if (gate.state === prior) continue;
      const merged =
        (GATE_RANK[gate.state] ?? GATE_RANK.unknown) > (GATE_RANK[prior] ?? GATE_RANK.unknown)
          ? gate.state
          : prior;
      gateStates.set(gate.id, merged);
      note(
        "gate_conflict",
        "Gate " + gate.id + " is recorded as " + prior + " and " + gate.state + " on " +
          owners.join(", ") + ". The stricter state (" + merged + ") is used.",
      );
    }
  }
  // Match serial's commercial release contract. This is a comparison of
  // stated terms, NOT an inference about elapsed time from weekly capacity.
  if (policy === "current") {
    const id = "delivery_window";
    if (decision.data.holdGate === id) {
      return fail("delivery_window_scope",
        "The buyer delivery window applies to every release. Choose a separate exception hold gate.");
    }
    const { promisedDays: promise, buyerMaxDays: deadline } = demand.data;
    const prior = gateStates.get(id);
    if (promise != null || deadline != null || prior !== undefined) {
      const derived = typeof promise !== "number" || !Number.isFinite(promise) ||
        typeof deadline !== "number" || !Number.isFinite(deadline)
        ? "unknown" : promise <= deadline ? "pass" : "fail";
      const state = prior && GATE_RANK[prior] > GATE_RANK[derived] ? prior : derived;
      gateStates.set(id, state);
      if (prior && derived === "unknown") {
        note("delivery_window_unrecorded",
          "The delivery window needs both a service promise and a buyer deadline. Release gate: " + state + ".");
      } else if (prior && prior !== derived) {
        note("delivery_window_conflict",
          "The recorded delivery window conflicts with the promise and buyer deadline. Stricter gate: " + state + ".");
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
      reason: "authority not confirmed",
    };
  }

  // Release gates (handbook: "every release has its required gate receipt"; "a
  // blocked approval prevents release"). Every gate a card records on this board
  // gates the release of every arm, as it does on the serial projection, except the
  // split's own hold gate: that one is the exception arm's authority check, with its
  // own placement, and the standard arm does not wait for it. A failed gate refuses
  // the case, an unknown or unrecorded one holds it; neither can pass by default.
  const requiredGates = [...gateStates.keys()]
    .filter((id) => id !== hold?.gateId)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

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
    arms: { standard: standardSteps, exception: exceptionSteps },
    cases: observedCases
      ? observedCases.map((entry) => ({
          id: entry.id,
          route: entry.route,
          ...(entry.source ? { source: entry.source } : {}),
        }))
      : { standard: standardCases, exception: exceptionCases, missing: missingCases },
    missing:
      decision.data.missing && missingCases > 0
        ? {
            disposition: decision.data.missing,
            reason: "triage attribute missing",
          }
        : null,
    order: observedCases ? "observed" : (decision.data.order ?? "standard_first"),
    gates: [...gateStates.entries()]
      .map(([id, state]) => {
        // A gate carries its source only when every card that records the gate in the state
        // used says which source it rests on; one unsourced card leaves the gate unsourced.
        const sources = gateSources.get(id) ?? [];
        const mine = sources.filter((entry) => entry.state === state);
        const sourceId = mine.length > 0 && mine.every((entry) => entry.sourceId) ? mine[0].sourceId : "";
        return sourceId ? { id, state, sourceId } : { id, state };
      })
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)),
    hold,
    requiredGates,
  };
  // The engine is the authority on what it accepts. Anything it refuses that the
  // checks above did not name (a count, a capacity or a price outside its range)
  // becomes a named diagnostic here, so a board never reaches `simulateRouted`
  // with a spec that throws.
  try {
    compileRouted(spec);
  } catch (problem) {
    return fail(
      "engine_rejected",
      "The routed engine cannot take this board: " +
        (problem instanceof Error ? problem.message : String(problem)) +
        ".",
    );
  }
  return { spec, diagnostics, baselineSeconds: decision.data.baselineSeconds ?? null };
}

function compileStep(
  node: BoardNode,
  poolId: string,
  arm: string,
  diagnostics: Diagnostic[],
): RoutedStep | null {
  const data = node.data;
  if (typeof data.activeSeconds !== "number" || data.activeSeconds <= 0) {
    diagnostics.push({
      severity: "error",
      code: "missing_time",
      message: "A step on the " + arm + " arm needs a positive active time.",
    });
    return null;
  }
  if (!Number.isInteger(data.activeSeconds) || data.activeSeconds > ROUTED_MAX_STEP_SECONDS) {
    diagnostics.push({
      severity: "error",
      code: "time_out_of_range",
      message:
        "A step on the " + arm + " arm records " + data.activeSeconds + " active seconds; " +
        "routed-week/1 takes a whole number of seconds up to " + ROUTED_MAX_STEP_SECONDS +
        " (one day) per step.",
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
    poolId,
    seconds: data.activeSeconds,
  };
}
