import type { BoardEdge, BoardNode, GateState } from "./types";

/**
 * "Trace one case" (handbook section 3, Workbench; section 6.1 step 6).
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
  /** Who can release the last step, and on what condition. */
  releaseOwner: string | null;
  releaseCondition: string | null;
  focusId: string | null;
  /** False when the volume route does not run demand -> steps -> economics. */
  ordered: boolean;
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

export function traceOf(
  nodes: BoardNode[],
  edges: BoardEdge[],
  focusId: string | null = null,
): Trace {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const demand = nodes.find((node) => node.data.family === "demand") ?? null;
  const economics = nodes.find((node) => node.data.family === "economics") ?? null;

  // The volume route only. A context wire explains a step; it does not order it.
  const next = new Map<string, string>();
  for (const edge of edges) {
    if (edge.relation === "flows_to") next.set(edge.source, edge.target);
  }

  const chain: BoardNode[] = [];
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
  const ordered = chain.length === processes.length && (processes.length === 0 || reachedOutcome);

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

  const poolFor = (stepId: string): string | null => {
    const edge = edges.find(
      (candidate) => candidate.relation === "uses_resource" && candidate.target === stepId,
    );
    const pool = edge ? byId.get(edge.source) : null;
    return pool ? text(pool.data.resourceLabel) ?? text(pool.data.resourceId) ?? pool.data.title : null;
  };

  const steps: TraceStep[] = chain.map((node, index) => {
    const data = node.data;
    const gates: TraceGate[] = (data.gates ?? []).map((gate) => ({
      id: gate.id,
      state: gate.state,
      reviewer: named(gate.reviewer),
      condition: text(gate.condition),
    }));
    const evidence = evidenceFor(node.id);
    const unknowns: string[] = [];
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
      pool: poolFor(node.id),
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

  const outcome: TraceOutcome | null = economics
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

  // The last gate on the route that names a person is the accountable release.
  const namingGates = steps.flatMap((step) =>
    step.gates.filter((gate) => gate.reviewer).map((gate) => ({ step, gate })),
  );
  const lastNaming = namingGates.at(-1) ?? null;
  const lastStep = steps.at(-1) ?? null;
  // The doer is not the releaser: an actor-only step falls through to the
  // decision owner, and with neither the release is honestly unnamed.
  const releaseOwner =
    lastNaming?.gate.reviewer ||
    lastStep?.owner ||
    named(demand?.data.decisionOwner) ||
    null;
  const releaseCondition =
    lastNaming?.gate.condition ??
    (lastStep?.owner && lastStep.artifactOut ? `${lastStep.owner} accepts ${lastStep.artifactOut}` : null);

  return {
    request,
    outcome,
    steps,
    unverified,
    releaseOwner,
    releaseCondition,
    focusId,
    ordered,
  };
}
