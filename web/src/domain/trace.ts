import type { BoardEdge, BoardNode, GateState } from "./types";

/**
 * "Read route and responsibilities": a static wiring read, not case playback.
 *
 * Reads the selected route in work order and answers four questions per step:
 * who owns it, what artifact goes in and comes out, what condition releases it
 * and who is allowed to say yes, and which evidence backs it. Anything the graph
 * does not state stays in `unverified` rather than being smoothed over.
 *
 * It is a pure selector over the same nodes and wires the engine projects, so a
 * trace can never disagree with the score about which steps exist.
 */

export type TraceGate = {
  id: string;
  state: GateState;
  reviewer: string | null;
  condition: string | null;
};

export type TraceEvidence = {
  id: string;
  title: string;
  review: string;
  quote: string | null;
  sourceTitle: string | null;
};

export type TraceStep = {
  id: string;
  index: number;
  title: string;
  actor: string;
  owner: string;
  tag: string | null;
  artifactIn: string | null;
  artifactOut: string | null;
  pool: string | null;
  gates: TraceGate[];
  evidence: TraceEvidence[];
  unknowns: string[];
  /** The first gate that is not `pass`, if any: this step is held, not released. */
  blockedBy: TraceGate | null;
  focus: boolean;
};

export type TraceRequest = {
  id: string;
  title: string;
  actor: string;
  units: number | null;
  unitLabel: string;
  priceKnown: boolean;
};

export type TraceOutcome = {
  id: string;
  title: string;
  currency: string;
  fixedKnown: boolean;
};

export type Trace = {
  request: TraceRequest | null;
  outcome: TraceOutcome | null;
  steps: TraceStep[];
  /** Everything the route cannot answer yet, in reading order. */
  unverified: string[];
  /** Accountable for the decision, not a grant of release authority. */
  decisionOwner: string | null;
  /** Unique recorded modeled gate, never proof that a case was released. */
  releaseGate: TraceGate | null;
  releaseOwner: string | null;
  releaseCondition: string | null;
  focusId: string | null;
  /** False when no single volume path to the outcome can be verified here. */
  ordered: boolean;
  route?: "standard" | "exception";
  routeIssue?: "choose-route" | "unverified-route";
};

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

// A placeholder in a manual map isn't a person or an accountable role.
function named(value: unknown) {
  const role = text(value);
  return role?.toLowerCase() === "unknown" ? null : role;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

type ReadPath = {
  chain: BoardNode[];
  route?: Trace["route"];
  routeIssue?: Trace["routeIssue"];
};

/** Validate declared topology without requiring time, count or solver data.
 * A common prefix or tail doesn't establish a choice of arm. These aren't
 * case visits or evidence of work performed. */
function readSplitPath(
  nodes: BoardNode[], edges: BoardEdge[], byId: Map<string, BoardNode>,
  demand: BoardNode | null, outcome: BoardNode | null, focusId: string | null,
): ReadPath {
  const invalid: ReadPath = { chain: [], routeIssue: "unverified-route" };
  const decisions = nodes.filter(n => n.data.family === "decision");
  if (!demand || !outcome || decisions.length !== 1 || byId.size !== nodes.length ||
    nodes.filter(n => n.data.family === "demand" || n.data.family === "economics").length !== 2) return invalid;
  const split = decisions[0];
  const outgoing = new Map<string, BoardEdge[]>();
  const volume = edges.filter(e => e.relation === "flows_to");
  if (new Set(volume.map(wire => wire.id)).size !== volume.length) return invalid;
  for (const wire of volume) {
    const list = outgoing.get(wire.source) ?? [];
    list.push(wire);
    outgoing.set(wire.source, list);
  }
  const onlyNext = (id: string) => {
    const wires = outgoing.get(id);
    return wires?.length === 1 && wires[0].sourceHandle === "volume_out" ? wires[0] : undefined;
  };
  const used = new Set<BoardEdge>();
  const follow = (first: BoardEdge | undefined, end: BoardNode): BoardNode[] | null => {
    const path: BoardNode[] = [];
    const seen = new Set<string>();
    let wire = first;
    while (wire && wire.targetHandle === "volume_in") {
      used.add(wire);
      if (wire.target === end.id) return path;
      const node = byId.get(wire.target);
      if (!node || node.data.family !== "process" || seen.has(node.id)) return null;
      seen.add(node.id);
      path.push(node);
      wire = onlyNext(node.id);
    }
    return null;
  };
  const splitWires = outgoing.get(split.id);
  if (splitWires?.length !== 2) return invalid;
  const prefix = follow(onlyNext(demand.id), split);
  const standard = follow(splitWires.find(e => e.sourceHandle === "standard_out"), outcome);
  const exception = follow(splitWires.find(e => e.sourceHandle === "exception_out"), outcome);
  if (!prefix || !standard || !exception || used.size !== volume.length) return invalid;
  const onStandard = standard.some(n => n.id === focusId);
  const onException = exception.some(n => n.id === focusId);
  if (onStandard === onException) return { chain: prefix, routeIssue: "choose-route" };
  return onStandard ? { chain: [...prefix, ...standard], route: "standard" }
    : { chain: [...prefix, ...exception], route: "exception" };
}

export function traceOf(
  nodes: BoardNode[],
  edges: BoardEdge[],
  focusId: string | null = null,
): Trace {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const demand = nodes.find((node) => node.data.family === "demand") ?? null;
  const economics = nodes.find((node) => node.data.family === "economics") ?? null;

  const decision = nodes.find(n => n.data.family === "decision");
  const splitPath = decision ? readSplitPath(nodes, edges, byId, demand, economics, focusId) : null;
  const chain = splitPath?.chain ?? [];
  const holdGate = decision?.data.holdGate;
  const gateApplies = (gate: { id: string }) => gate.id !== holdGate || splitPath?.route === "exception";
  let ordered = !!splitPath?.route;
  if (!splitPath) {
    // The volume route only. A context wire explains a step; it does not order it.
    const next = new Map<string, string>();
    for (const edge of edges) {
      if (edge.relation === "flows_to") next.set(edge.source, edge.target);
    }

    const seen = new Set<string>();
    let cursor = demand?.id;
    let lastVisited: string | undefined;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      lastVisited = cursor;
      const node = byId.get(cursor);
      if (node && node.data.family === "process") chain.push(node);
      cursor = next.get(cursor);
    }
    const reachedOutcome = economics !== null && lastVisited === economics.id;
    const processes = nodes.filter((node) => node.data.family === "process");
    ordered = chain.length === processes.length && (processes.length === 0 || reachedOutcome);
  }

  const evidenceFor = (stepId: string): TraceEvidence[] =>
    edges
      .filter((edge) => edge.relation === "attaches_evidence" && edge.target === stepId)
      .map((edge) => byId.get(edge.source))
      .filter((node): node is BoardNode => Boolean(node))
      .map((node) => ({
        id: node.id,
        title: node.data.title,
        review: node.data.review ?? "assumed",
        quote: text(node.data.quote),
        sourceTitle: text(node.data.sourceTitle),
      }));

  const resourceLinks = new Map<string, BoardEdge[]>();
  for (const edge of edges) if (edge.relation === "uses_resource") {
    const links = resourceLinks.get(edge.target) ?? [];
    links.push(edge);
    resourceLinks.set(edge.target, links);
  }
  const poolFor = (node: BoardNode) => {
    const links = resourceLinks.get(node.id) ?? [];
    const edge = links[0];
    const pool = edge ? byId.get(edge.source) : null;
    const key = pool?.data.resourceId ?? pool?.id;
    const declared = node.data.resourceId;
    const unclear = !!splitPath && (links.length > 1 || (!!edge && (
      !pool || pool.data.family !== "constraint" || (!!declared && declared !== key) ||
      (edge.sourceHandle ?? "resource_out") !== "resource_out" ||
      (edge.targetHandle ?? "resource_in") !== "resource_in"
    )));
    return {
      label: pool && !unclear ? text(pool.data.resourceLabel) ?? text(pool.data.resourceId) ?? pool.data.title : null,
      unclear,
    };
  };

  const steps: TraceStep[] = chain.map((node, index) => {
    const data = node.data;
    const gates: TraceGate[] = (data.gates ?? []).filter(gateApplies).map((gate) => ({
      id: gate.id,
      state: gate.state,
      reviewer: named(gate.reviewer),
      condition: text(gate.condition),
    }));
    const evidence = evidenceFor(node.id);
    const pool = poolFor(node);
    const unknowns: string[] = [];
    if (pool.unclear) unknowns.push("resource assignment unclear");
    if (!text(data.artifactIn)) unknowns.push("artifact in");
    if (!text(data.artifactOut)) unknowns.push("artifact out");
    // The actor does the work; the owner is accountable for it. A step that
    // names only an actor has no accountable owner, and that is a finding.
    if (!named(data.owner)) unknowns.push("accountable owner");
    if (numberOrNull(data.activeSeconds) === null) unknowns.push("active time");
    for (const gate of gates) {
      if (gate.state === "unknown") unknowns.push(`${gate.id} approval`);
      if (!gate.reviewer) unknowns.push(`no named releaser for ${gate.id}`);
    }
    for (const claim of evidence) {
      if (claim.review !== "supported") {
        unknowns.push(`evidence: ${claim.title} is ${claim.review}`);
      }
    }
    return {
      id: node.id,
      index: index + 1,
      title: data.title,
      actor: named(data.actor) ?? "",
      owner: named(data.owner) ?? "",
      tag: text(data.tag),
      artifactIn: text(data.artifactIn),
      artifactOut: text(data.artifactOut),
      pool: pool.label,
      gates,
      evidence,
      unknowns,
      blockedBy: gates.find((gate) => gate.state !== "pass") ?? null,
      focus: node.id === focusId,
    };
  });

  const request: TraceRequest | null = demand
    ? {
        id: demand.id,
        title: demand.data.title,
        actor: named(demand.data.actor) ?? "",
        units: numberOrNull(demand.data.requestedUnits),
        unitLabel: text(demand.data.unitLabel) ?? "order",
        priceKnown: numberOrNull(demand.data.unitPriceCents) !== null,
      }
    : null;

  const outcome: TraceOutcome | null = economics && !splitPath?.routeIssue
    ? {
        id: economics.id,
        title: economics.data.title,
        currency: economics.data.currency === "USD" ? "USD" : "CAD",
        fixedKnown: numberOrNull(economics.data.fixedWeeklyCents) !== null,
      }
    : null;

  const unverified: string[] = [];
  if (request && !request.priceKnown) unverified.push("selling price");
  if (demand && numberOrNull(demand.data.buyerMaxDays) === null) unverified.push("buyer deadline");
  if (demand && !text(demand.data.cohort)) unverified.push("eligible cohort");
  for (const step of steps) {
    for (const unknown of step.unknowns) unverified.push(`${step.title}: ${unknown}`);
  }
  if (outcome && !outcome.fixedKnown) unverified.push("fixed weekly cost");
  // Handbook 6.1 and 6.2 separate the clocks: occupied work is not elapsed time.
  // Without a recorded interval the trace cannot answer "how long did the case
  // take", and saying so is the honest answer rather than implying the minutes.
  if (demand && numberOrNull(demand.data.elapsedDays) === null) {
    unverified.push("elapsed days from request to release");
  }

  // Model gate declarations apply globally except the decision's exception-only
  // hold gate. A single recorded reviewer is not a grant, and ambiguous records
  // are never reduced to the last named person. A delivery test is not delegation.
  const applicable = nodes.flatMap(node => node.data.gates ?? []).filter(gateApplies);
  const declaredGate = applicable.length === 1 ? applicable[0] : null;
  const releaseGate: TraceGate | null = ordered && demand && economics && declaredGate &&
      declaredGate.id !== "delivery_window" &&
      (!holdGate || splitPath?.route !== "exception" || declaredGate.id === holdGate) ? {
        id: declaredGate.id,
        state: declaredGate.state,
        reviewer: named(declaredGate.reviewer),
        condition: text(declaredGate.condition),
      } : null;

  return {
    request,
    outcome,
    steps,
    unverified,
    decisionOwner: named(demand?.data.decisionOwner),
    releaseGate,
    releaseOwner: releaseGate?.reviewer ?? null,
    releaseCondition: releaseGate?.condition ?? null,
    focusId,
    ordered,
    ...(splitPath?.routeIssue ? { routeIssue: splitPath.routeIssue } : splitPath?.route ? { route: splitPath.route } : {}),
  };
}
