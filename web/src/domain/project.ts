import { compileSerialPath, simulate } from "../engine/simulate.mjs";
import type { Scenario } from "../engine/simulate.mjs";
import type { BoardEdge, BoardNode, CardData, GateState } from "./types";
import { resolveVariableCost } from "./variableCost";

export type Diagnostic = {
  severity: "error" | "note";
  code: string;
  message: string;
};

export type Simulation = ReturnType<typeof simulate>;

export type Projection = {
  scenario: Scenario | null;
  result: Simulation | null;
  diagnostics: Diagnostic[];
  processIds: string[];
};

const ACTIVE = new Set(["demand", "process", "economics"]);

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function gateState(value: unknown): GateState | null {
  return value === "pass" || value === "fail" || value === "unknown" ? value : null;
}

/** Drafts may contain unfinished assignments. Never select a pool by array
 * order: a card move or a replay must not change the answer. */
export function serialPoolAmbiguity(
  nodes: BoardNode[], edges: Pick<BoardEdge, "relation" | "target">[],
): Diagnostic | null {
  const pools = new Set<string>();
  for (const node of nodes) {
    if (node.data.family !== "constraint") continue;
    const id = node.data.resourceId ?? node.id;
    if (pools.has(id)) return { severity: "error", code: "duplicate_resource",
      message: "Two capacity cards use the same pool ID. Keep one card per pool." };
    pools.add(id);
  }
  const wired = new Set<string>();
  for (const edge of edges) {
    if (edge.relation !== "uses_resource") continue;
    if (wired.has(edge.target)) return { severity: "error", code: "multiple_resource_wires",
      message: "One step has several capacity wires. Keep one pool assignment per step." };
    wired.add(edge.target);
  }
  return null;
}

/**
 * The only bridge from the drawing to the arithmetic. It strips labels,
 * positions, prose and visual state; the engine receives typed integers only.
 * An unsupported topology or a structural hole returns no scenario, never a
 * guessed number.
 */
export function projectGraph(
  nodes: BoardNode[],
  edges: BoardEdge[],
  requestedUnits: number,
): Projection {
  const diagnostics: Diagnostic[] = [];
  const fail = (code: string, message: string): Projection => ({
    scenario: null,
    result: null,
    diagnostics: [...diagnostics, { severity: "error", code, message }],
    processIds: [],
  });

  const demand = nodes.find((node) => node.data.family === "demand");
  const economics = nodes.find((node) => node.data.family === "economics");
  if (!demand) return fail("missing_demand", "Add one demand card so the route has a volume.");
  if (!economics) return fail("missing_economics", "Add one economics card so the route has a payer.");

  const active = nodes
    .filter((node) => ACTIVE.has(node.data.family))
    .map((node) => ({ id: node.id, kind: node.data.family }));

  const flowEdges = edges
    .filter((edge) => edge.relation === "flows_to")
    .map((edge) => ({
      source: edge.source,
      target: edge.target,
      relation: edge.relation,
      sourceHandle: edge.sourceHandle ?? undefined,
      targetHandle: edge.targetHandle ?? undefined,
    }));

  let processIds: string[];
  try {
    processIds = compileSerialPath(active, flowEdges);
  } catch (error) {
    return fail("topology", error instanceof Error ? error.message : "The route is not serial.");
  }

  const ambiguous = serialPoolAmbiguity(nodes, edges);
  if (ambiguous) return fail(ambiguous.code, ambiguous.message);
  const resources: Scenario["resources"] = [];
  const seenResources = new Set<string>();
  for (const node of nodes) {
    if (node.data.family !== "constraint") continue;
    const id = node.data.resourceId ?? node.id;
    seenResources.add(id);
    resources.push({ id, availableSeconds: numberOrNull(node.data.availableSeconds) });
  }
  if (resources.length === 0) {
    return fail("missing_resource", "Add a capacity card and assign the process to its pool.");
  }

  // Handbook 285: a resource wire associates a process with one pool. When a
  // wire exists it wins; a mismatched pool field is a structural error. A card
  // with no wire still projects from its field so an older draft remains
  // editable, and a note names the missing wire.
  const wiredPool = new Map<string, string>();
  for (const edge of edges) {
    if (edge.relation !== "uses_resource") continue;
    const source = nodes.find((candidate) => candidate.id === edge.source);
    if (!source || source.data.family !== "constraint") continue;
    wiredPool.set(edge.target, source.data.resourceId ?? source.id);
  }

  const steps: Scenario["steps"] = [];
  for (const id of processIds) {
    const node = nodes.find((candidate) => candidate.id === id);
    if (!node) return fail("missing_process", `The route references a missing process ${id}.`);
    const data: CardData = node.data;
    const batchSize = data.batchSize;
    if (typeof batchSize !== "number" || !Number.isInteger(batchSize) || batchSize <= 0) {
      return fail("batch_size", `“${data.title}” needs a whole batch size greater than zero.`);
    }
    const fieldPool = data.resourceId ?? "";
    const wirePool = wiredPool.get(id);
    if (wirePool && fieldPool && wirePool !== fieldPool) {
      return fail(
        "resource_mismatch",
        `“${data.title}” is wired to “${wirePool}” but its pool field says “${fieldPool}”. Reconcile the wire or the field.`,
      );
    }
    if (!wirePool && fieldPool) {
      diagnostics.push({
        severity: "note",
        code: "missing_resource_wire",
        message: `“${data.title}” has no resource wire; the pool field “${fieldPool}” is used.`,
      });
    }
    const resourceId = wirePool ?? fieldPool;
    if (!resourceId || !seenResources.has(resourceId)) {
      return fail(
        "unassigned_pool",
        `“${data.title}” draws from “${resourceId || "no pool"}”, which no capacity card defines.`,
      );
    }
    steps.push({
      id,
      resourceId,
      activeSeconds: numberOrNull(data.activeSeconds),
      setupSeconds: numberOrNull(data.setupSeconds),
      batchSize,
      reworkBps: numberOrNull(data.reworkBps),
      rateCentsPerHour: numberOrNull(data.rateCentsPerHour),
      unitCents: numberOrNull(data.unitCents),
      repeatCents: numberOrNull(data.repeatCents),
      setupCents: numberOrNull(data.setupCents),
    });
  }

  // A gate id may appear on more than one card. Collecting the first one seen
  // let a duplicate silently suppress a veto, so node order could release work
  // that another card holds. The merge is conservative and order-independent:
  // fail beats unknown beats pass, and a disagreement is named.
  const GATE_RANK: Record<GateState, number> = { pass: 0, unknown: 1, fail: 2 };
  const gateStateById = new Map<string, GateState>();
  const gateOwners = new Map<string, string[]>();
  for (const node of nodes) {
    for (const gate of node.data.gates ?? []) {
      const state = gateState(gate.state);
      if (!state) return fail("gate_state", `Gate “${gate.id}” has no pass, fail or unknown state.`);
      const prior = gateStateById.get(gate.id);
      if (prior === undefined) {
        gateStateById.set(gate.id, state);
        gateOwners.set(gate.id, [node.data.title]);
        continue;
      }
      const owners = gateOwners.get(gate.id) ?? [];
      if (!owners.includes(node.data.title)) owners.push(node.data.title);
      gateOwners.set(gate.id, owners);
      const merged = GATE_RANK[state] > GATE_RANK[prior] ? state : prior;
      if (state !== prior) {
        diagnostics.push({
          severity: "error",
          code: "gate_conflict",
          message:
            `“${gate.id}” is recorded as ${prior} and ${state} on ${owners.join(", ")}. ` +
            `The stricter state (${merged}) is used; swapping card order cannot release the work.`,
        });
      }
      gateStateById.set(gate.id, merged);
    }
  }
  const gates: Scenario["gates"] = [...gateStateById].map(([id, state]) => ({ id, state }));

  // The service promise is a gate, not a cost: a five-day pooled route fails a
  // three-day buyer deadline even when its contribution looks better. When a
  // card also carries the id, the stricter state survives.
  const promisedDays = numberOrNull(demand.data.promisedDays);
  const buyerMaxDays = numberOrNull(demand.data.buyerMaxDays);
  // A recorded approval for the delivery window is only meaningful beside a
  // deadline, so the block runs whenever EITHER side exists — including the case
  // where the card carries the gate and the branch records neither number. That
  // last case used to skip the block entirely and let "pass" stand.
  const existingDeliveryGate = gateStateById.get("delivery_window");
  if (promisedDays !== null || buyerMaxDays !== null || existingDeliveryGate !== undefined) {
    const derived: GateState =
      promisedDays === null || buyerMaxDays === null
        ? "unknown"
        : promisedDays <= buyerMaxDays
          ? "pass"
          : "fail";
    const existing = gateStateById.get("delivery_window");
    if (existing === undefined) {
      gates.push({ id: "delivery_window", state: derived });
    } else if (derived === "unknown") {
      // A recorded approval cannot supply a deadline the branch never states.
      // Handbook 9: "Unsupported legacy ambiguity gives a diagnostic." Reading
      // the card's "pass" here let an unknown deadline release work whenever a
      // card happened to carry the gate, and the same graph without the card
      // said "unknown" — the gate itself changed the answer.
      //
      // A recorded FAIL is not optimistic and must never be softened: it is the
      // stricter state, so GATE_RANK keeps it and the route stays blocked.
      const entry = gates.find((gate) => gate.id === "delivery_window");
      const strictest = GATE_RANK[existing] > GATE_RANK.unknown ? existing : "unknown";
      if (entry) entry.state = strictest;
      else gates.push({ id: "delivery_window", state: strictest });
      diagnostics.push({
        severity: "error",
        code: "delivery_window_unrecorded",
        message:
          `The recorded delivery_window approval says ${existing}, but the branch does not record ` +
          `${promisedDays === null && buyerMaxDays === null ? "a promise or a buyer deadline" : promisedDays === null ? "a promise" : "a buyer deadline"}. ` +
          "The gate stays unknown until both are recorded; an approval is not a deadline.",
      });
    } else if (derived !== existing) {
      const merged = GATE_RANK[derived] > GATE_RANK[existing] ? derived : existing;
      const entry = gates.find((gate) => gate.id === "delivery_window");
      if (entry) entry.state = merged;
      diagnostics.push({
        severity: "error",
        code: "delivery_window_conflict",
        message:
          `The recorded delivery_window approval says ${existing}, but the promise of ` +
          `${promisedDays ?? "unknown"} days against a ${buyerMaxDays ?? "unknown"}-day deadline says ${derived}. ` +
          `The stricter state (${merged}) is used.`,
      });
    }
  }

  const currency = economics.data.currency === "USD" ? "USD" : "CAD";
  // Cost intent, not just a number (M1.1): excluded passes no charge, unknown
  // withholds money, a legacy record is withheld and named rather than guessed.
  const variableCharge = resolveVariableCost(economics.data);
  if (variableCharge.diagnostic) {
    diagnostics.push({
      severity: "note",
      code:
        variableCharge.basis === "legacy_unspecified"
          ? "variable_cost_legacy"
          : "variable_cost_inconsistent",
      message: variableCharge.diagnostic,
    });
  }
  const scenario: Scenario = {
    currency,
    requestedUnits,
    unitPriceCents: numberOrNull(demand.data.unitPriceCents),
    fixedWeeklyCents: numberOrNull(economics.data.fixedWeeklyCents),
    variableCentsPerUnit: variableCharge.engineValue,
    resources,
    gates,
    steps,
  };

  try {
    const result = simulate(scenario);
    return { scenario, result, diagnostics, processIds };
  } catch (error) {
    return {
      scenario,
      result: null,
      diagnostics: [
        ...diagnostics,
        {
          severity: "error",
          code: "simulation",
          message: error instanceof Error ? error.message : "The scenario was rejected.",
        },
      ],
      processIds,
    };
  }
}

/**
 * The pool that binds a projection: a blocked pool first, then the highest
 * utilisation among pools that actually have capacity. One rule, so the engine
 * key, the driver text and the shortlist cannot disagree about the bottleneck.
 */
export function bindingPoolId(result: Simulation | null): string | null {
  const pools = result?.requested.pools ?? [];
  const blocked = pools.filter((pool) => pool.state === "blocked");
  const considered =
    blocked.length > 0
      ? blocked
      : pools.filter(
          (pool) => typeof pool.availableSeconds === "number" && (pool.availableSeconds ?? 0) > 0,
        );
  if (considered.length === 0) return null;
  const utilisation = (pool: (typeof pools)[number]) =>
    Number(pool.usedTicks ?? pool.minimumTicks ?? "0") / (pool.availableSeconds ?? 1);
  return [...considered].sort((left, right) => utilisation(right) - utilisation(left))[0]?.id ?? null;
}

/** The pool a card points at, so the inspector and score agree with the engine. */
export function poolFor(result: Simulation | null, resourceId: string) {
  return result?.requested.pools.find((pool) => pool.id === resourceId) ?? null;
}

/**
 * Handbook 796: name the unresolved input that would change the decision, and
 * why. It reads the same projection the score does; it never guesses a value.
 */
export function decisionDriver(nodes: BoardNode[], projection: Projection): string {
  const processUnknowns: string[] = [];
  const capacityUnknowns: string[] = [];
  const gateUnknowns: string[] = [];
  const demandUnknowns: string[] = [];
  for (const node of nodes) {
    if (node.data.family === "process" && typeof node.data.activeSeconds !== "number") {
      processUnknowns.push(`${node.data.title} active time`);
    }
    if (node.data.family === "constraint" && typeof node.data.availableSeconds !== "number") {
      capacityUnknowns.push(`${node.data.resourceId ?? node.id} capacity`);
    }
    if (node.data.family === "demand" && typeof node.data.unitPriceCents !== "number") {
      demandUnknowns.push("selling price");
    }
    for (const gate of node.data.gates ?? []) {
      if (gate.state === "unknown") gateUnknowns.push(`${gate.id} approval`);
    }
  }
  // Time and capacity are structural: a zero-volume "pass" is not a meaningful
  // answer while either is unknown. Price comes after the route is computable.
  const unknowns = [
    ...processUnknowns,
    ...capacityUnknowns,
    ...gateUnknowns,
    ...demandUnknowns,
  ];
  const status = projection.result?.requested.status;
  const blocked = (projection.result?.requested.pools ?? []).filter(
    (pool) => pool.state === "blocked",
  );
  if (status === "blocked" && blocked.length > 0) {
    return (
      `The binding pool is ${blocked.map((pool) => pool.id).join(" + ")}. ` +
      (unknowns.length
        ? `Relieving it changes feasibility; the next unresolved input is ${unknowns[0]}.`
        : "Relieving it changes feasibility; every other input is present.")
    );
  }
  if (status === "unknown") {
    return unknowns.length
      ? `The result is open because ${unknowns[0]} is unknown. Resolving it changes the decision.`
      : "The result is unknown; check the gates and time inputs.";
  }
  if (unknowns.length > 0) {
    return `The result is feasible today; ${unknowns[0]} is the unresolved input most likely to change it.`;
  }
  const assumedEvidence = nodes.filter(
    (node) =>
      node.data.family === "evidence" &&
      (node.data.review ?? "assumed") !== "supported",
  ).length;
  if (assumedEvidence > 0) {
    return `The route is feasible today; ${assumedEvidence} evidence claim${
      assumedEvidence === 1 ? " is" : "s are"
    } still assumed, not supported by a reviewer.`;
  }
  return "No unresolved input changes the decision today.";
}

/**
 * The keyed capacity answer for the practice item: the most whole orders the
 * current scenario can serve as it stands, and with one extra operator shift
 * (+120 minutes on the process's pool). It asks the engine, so a batch setup
 * or a rework rate cannot drift the practice key away from the canvas.
 */
export function capacityKey(
  scenario: Scenario | null,
  resourceId: string,
): {
  now: number | null;
  transfer: number | null;
  binding: string | null;
  bindingTransfer: string | null;
} {
  if (!scenario) {
    return { now: null, transfer: null, binding: null, bindingTransfer: null };
  }
  const horizon = 10_000;
  const bindingOf = (result: Simulation | null): string | null => bindingPoolId(result);
  try {
    const nowResult = simulate({ ...scenario, requestedUnits: horizon });
    const transferResult = simulate({
      ...scenario,
      requestedUnits: horizon,
      resources: scenario.resources.map((resource) =>
        resource.id === resourceId && typeof resource.availableSeconds === "number"
          ? { ...resource, availableSeconds: resource.availableSeconds + 7_200 }
          : resource,
      ),
    });
    return {
      now: nowResult.feasible?.units ?? null,
      transfer: transferResult.feasible?.units ?? null,
      binding: bindingOf(nowResult),
      bindingTransfer: bindingOf(transferResult),
    };
  } catch {
    return { now: null, transfer: null, binding: null, bindingTransfer: null };
  }
}
