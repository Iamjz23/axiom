import { resolveVariableCost } from "./variableCost";
import type { Diagnostic } from "./project";
import type { BoardEdge, BoardNode, ContextLabel, Family, Relation } from "./types";

/**
 * The graph outline (UX-02 / UX-07): the board read as an ordered list, so a
 * person who cannot or does not want to use the canvas can still follow the
 * route, see each step's incoming and outgoing wires and its current issue, and
 * jump to a neighbour. It is a pure function of the graph and, optionally, of the
 * diagnostics the projection already produced; it never computes a number.
 */

export type OutlineIssue = {
  code: string;
  text: string;
  /** `error` blocks a result; `note` names an unknown or an open question. */
  severity: "error" | "note";
};

export type RouteKind = "volume" | "minutes" | "claim" | "action" | "context";

export type RouteSummary = {
  edgeId: string;
  relation: Relation;
  kind: RouteKind;
  contextLabel?: ContextLabel;
  /** Which arm of a split carries this wire, when it is one. */
  arm?: "standard" | "exception";
  counterpartId: string;
  counterpartTitle: string;
  /** The title, with the id appended when another card shares the title. */
  counterpartLabel: string;
  /** e.g. "Volume out (standard arm) to Print labels". */
  text: string;
};

export type OutlineRow = {
  id: string;
  index: number;
  family: Family;
  title: string;
  /** The title, with the id appended when another card shares the title. */
  label: string;
  /** What this card counts, when the card says so; never invented. */
  unit: string | null;
  incoming: RouteSummary[];
  outgoing: RouteSummary[];
  /** The most important issue, or null. */
  issue: OutlineIssue | null;
  issues: OutlineIssue[];
  neighbours: {
    /** Cards that send volume into this one. */
    upstream: string[];
    /** Cards this one sends volume to. */
    downstream: string[];
    /** Evidence cards attached to this one. */
    sources: string[];
    /** For an evidence card: the cards its claim is attached to. */
    attachedTo: string[];
    /** Pools, action chips and context wires, either direction. */
    related: string[];
  };
  /** One sentence a screen reader can read for the row. */
  description: string;
};

export type OutlineModel = {
  rows: OutlineRow[];
  /** Diagnostics that name no single card (a missing demand, a broken route). */
  general: Diagnostic[];
};

export type OutlineProjection = { diagnostics: Diagnostic[] };

const FAMILY_WORD: Record<Family, string> = {
  demand: "Demand",
  process: "Process",
  constraint: "Capacity",
  decision: "Split",
  economics: "Outcome",
  evidence: "Evidence",
  action: "Action",
};

const RELATION_ORDER: Relation[] = [
  "flows_to",
  "uses_resource",
  "attaches_evidence",
  "targets",
  "context",
];

const KIND: Record<Relation, RouteKind> = {
  flows_to: "volume",
  uses_resource: "minutes",
  attaches_evidence: "claim",
  targets: "action",
  context: "context",
};

const KIND_WORD: Record<RouteKind, string> = {
  volume: "Volume",
  minutes: "Minutes",
  claim: "Claim",
  action: "Action",
  context: "Context",
};

function titleOf(node: BoardNode): string {
  const title = node.data.title;
  return typeof title === "string" && title.trim() ? title : node.id;
}

function idOrder(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function armOf(edge: BoardEdge): "standard" | "exception" | undefined {
  if (edge.relation !== "flows_to") return undefined;
  if (edge.sourceHandle === "standard_out") return "standard";
  if (edge.sourceHandle === "exception_out") return "exception";
  return undefined;
}

/**
 * Stable reading order: follow volume from each demand card (a split's standard
 * arm before its exception arm, so the two arms read side by side), then every
 * remaining card by id. Breadth order means the outcome card follows both arms.
 */
export function outlineOrder(nodes: BoardNode[], edges: BoardEdge[]): string[] {
  const known = new Set(nodes.map((node) => node.id));
  const flow = edges.filter(
    (edge) => edge.relation === "flows_to" && known.has(edge.source) && known.has(edge.target),
  );
  const outgoing = new Map<string, BoardEdge[]>();
  for (const edge of flow) {
    const list = outgoing.get(edge.source) ?? [];
    list.push(edge);
    outgoing.set(edge.source, list);
  }
  const armRank = (edge: BoardEdge) => (armOf(edge) === "exception" ? 1 : 0);
  for (const list of outgoing.values()) {
    list.sort((a, b) => armRank(a) - armRank(b) || idOrder(a.target, b.target) || idOrder(a.id, b.id));
  }

  const demands = nodes
    .filter((node) => node.data.family === "demand")
    .map((node) => node.id)
    .sort(idOrder);

  // The cards volume can reach from a demand card.
  const reachable = new Set<string>(demands);
  const stack = [...demands];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const edge of outgoing.get(current) ?? []) {
      if (!reachable.has(edge.target)) {
        reachable.add(edge.target);
        stack.push(edge.target);
      }
    }
  }

  const indegree = new Map<string, number>();
  for (const id of reachable) indegree.set(id, 0);
  for (const edge of flow) {
    if (reachable.has(edge.source) && reachable.has(edge.target)) {
      indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
    }
  }

  const order: string[] = [];
  const placed = new Set<string>();
  const queue = demands.filter((id) => (indegree.get(id) ?? 0) === 0);
  for (const id of queue) placed.add(id);
  while (queue.length > 0) {
    const current = queue.shift() as string;
    order.push(current);
    for (const edge of outgoing.get(current) ?? []) {
      if (!reachable.has(edge.target)) continue;
      const remaining = (indegree.get(edge.target) ?? 0) - 1;
      indegree.set(edge.target, remaining);
      if (remaining <= 0 && !placed.has(edge.target)) {
        placed.add(edge.target);
        queue.push(edge.target);
      }
    }
  }
  // A cycle leaves reachable cards unplaced; they still appear, by id.
  const rest = nodes
    .map((node) => node.id)
    .filter((id) => !placed.has(id))
    .sort(idOrder);
  return [...order, ...rest];
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function unitOf(node: BoardNode, flowUnit: string | null): string | null {
  const data = node.data;
  switch (data.family) {
    case "demand":
      return (data.unitLabel?.trim() || data.unitOfWork?.trim() || null) ?? null;
    case "process":
    case "decision":
      return flowUnit;
    case "constraint":
      return "minutes";
    case "economics":
      return data.currency ?? null;
    case "evidence":
      return data.units?.trim() || null;
    default:
      return null;
  }
}

function describeDiagnosticOwner(
  diagnostic: Diagnostic,
  nodes: BoardNode[],
): string[] | "general" {
  const { code, message } = diagnostic;
  switch (code) {
    case "delivery_window_unrecorded":
    case "delivery_window_conflict":
      return nodes.filter((node) => node.data.family === "demand").map((node) => node.id);
    case "variable_cost_legacy":
    case "variable_cost_inconsistent":
      return nodes.filter((node) => node.data.family === "economics").map((node) => node.id);
    case "duplicate_resource": {
      const matches = nodes.filter(
        (node) => node.data.family === "constraint" && message.includes(`“${node.data.resourceId ?? node.id}”`),
      );
      return matches.length > 0 ? matches.map((node) => node.id) : "general";
    }
    case "batch_size":
    case "resource_mismatch":
    case "unassigned_pool":
    case "missing_resource_wire": {
      // The message names the card by title. Two cards that share a title cannot
      // be told apart, so an ambiguous message stays general rather than
      // pointing at the wrong card.
      const matches = nodes.filter((node) => message.includes(`“${titleOf(node)}”`));
      return matches.length === 1 ? [matches[0].id] : "general";
    }
    case "missing_process": {
      const matches = nodes.filter((node) => message.includes(node.id));
      return matches.length === 1 ? [matches[0].id] : "general";
    }
    default:
      return "general";
  }
}

export function buildOutlineModel(
  nodes: BoardNode[],
  edges: BoardEdge[],
  projection?: OutlineProjection | null,
): OutlineModel {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const liveEdges = edges.filter((edge) => byId.has(edge.source) && byId.has(edge.target));
  const titleCount = new Map<string, number>();
  for (const node of nodes) titleCount.set(titleOf(node), (titleCount.get(titleOf(node)) ?? 0) + 1);
  const labelOf = (node: BoardNode): string =>
    (titleCount.get(titleOf(node)) ?? 0) > 1 ? `${titleOf(node)} (${node.id})` : titleOf(node);

  const order = outlineOrder(nodes, liveEdges);
  const rank = new Map(order.map((id, index) => [id, index]));
  const byRank = (left: string, right: string) => (rank.get(left) ?? 0) - (rank.get(right) ?? 0);

  const demand = nodes.find((node) => node.data.family === "demand");
  const flowUnit = demand ? unitOf(demand, null) : null;

  // Diagnostics: attach the ones that name one card, keep the rest general.
  const perNode = new Map<string, OutlineIssue[]>();
  const general: Diagnostic[] = [];
  for (const diagnostic of projection?.diagnostics ?? []) {
    const owner = describeDiagnosticOwner(diagnostic, nodes);
    if (owner === "general" || owner.length === 0) {
      general.push(diagnostic);
      continue;
    }
    for (const id of owner) {
      const list = perNode.get(id) ?? [];
      list.push({ code: diagnostic.code, text: diagnostic.message, severity: diagnostic.severity });
      perNode.set(id, list);
    }
  }

  const summaryOf = (edge: BoardEdge, direction: "in" | "out"): RouteSummary => {
    const counterpart = byId.get(direction === "in" ? edge.source : edge.target) as BoardNode;
    const kind = KIND[edge.relation] ?? "volume";
    const arm = armOf(edge);
    const word =
      kind === "context"
        ? `Context (${edge.contextLabel ?? "information"})`
        : KIND_WORD[kind];
    const text =
      `${word} ${direction}` +
      (arm ? ` (${arm} arm)` : "") +
      ` ${direction === "in" ? "from" : "to"} ${labelOf(counterpart)}`;
    return {
      edgeId: edge.id,
      relation: edge.relation,
      kind,
      ...(edge.contextLabel ? { contextLabel: edge.contextLabel } : {}),
      ...(arm ? { arm } : {}),
      counterpartId: counterpart.id,
      counterpartTitle: titleOf(counterpart),
      counterpartLabel: labelOf(counterpart),
      text,
    };
  };

  const relationRank = (relation: Relation) => {
    const index = RELATION_ORDER.indexOf(relation);
    return index < 0 ? RELATION_ORDER.length : index;
  };
  const sortSummaries = (list: RouteSummary[]) =>
    list.sort(
      (a, b) =>
        relationRank(a.relation) - relationRank(b.relation) ||
        (a.arm === "exception" ? 1 : 0) - (b.arm === "exception" ? 1 : 0) ||
        idOrder(a.counterpartId, b.counterpartId) ||
        idOrder(a.edgeId, b.edgeId),
    );

  const poolUsed = new Set<string>();
  for (const edge of liveEdges) {
    if (edge.relation === "uses_resource") poolUsed.add(edge.source);
  }
  for (const node of nodes) {
    if (node.data.family === "process" && node.data.resourceId) {
      for (const pool of nodes) {
        if (pool.data.family === "constraint" && (pool.data.resourceId ?? pool.id) === node.data.resourceId) {
          poolUsed.add(pool.id);
        }
      }
    }
  }

  const rows: OutlineRow[] = order.map((id, index) => {
    const node = byId.get(id) as BoardNode;
    const data = node.data;
    const incomingEdges = liveEdges.filter((edge) => edge.target === id);
    const outgoingEdges = liveEdges.filter((edge) => edge.source === id);
    const incoming = sortSummaries(incomingEdges.map((edge) => summaryOf(edge, "in")));
    const outgoing = sortSummaries(outgoingEdges.map((edge) => summaryOf(edge, "out")));

    const volumeIn = incomingEdges.filter((edge) => edge.relation === "flows_to");
    const volumeOut = outgoingEdges.filter((edge) => edge.relation === "flows_to");
    const hasPoolWire = incomingEdges.some((edge) => edge.relation === "uses_resource");

    const issues: OutlineIssue[] = [...(perNode.get(id) ?? [])];
    const error = (code: string, text: string) => issues.push({ code, text, severity: "error" });
    const note = (code: string, text: string) => issues.push({ code, text, severity: "note" });

    if (data.family === "process") {
      if (volumeIn.length === 0) error("no_volume_in", "No volume wire comes in, so no cases reach this step.");
      if (volumeOut.length === 0) error("no_volume_out", "No volume wire goes out, so released work goes nowhere.");
      if (!hasPoolWire && !data.resourceId) error("missing_pool", "No capacity pool is assigned to this step.");
      if (!isNumber(data.activeSeconds)) note("unknown_time", "Active time per case is unknown.");
      const unknownCost = [
        !isNumber(data.rateCentsPerHour) ? "labour rate" : null,
        !isNumber(data.unitCents) ? "material cost per unit" : null,
        !isNumber(data.setupCents) ? "setup cost" : null,
      ].filter((item): item is string => item !== null);
      if (unknownCost.length > 0) note("unknown_cost", `Cost is unknown: ${unknownCost.join(", ")}.`);
    } else if (data.family === "constraint") {
      if (!isNumber(data.availableSeconds)) note("missing_capacity", "Available minutes for this pool are unknown.");
      if (!poolUsed.has(id)) note("unused_pool", "No step draws from this pool.");
    } else if (data.family === "demand") {
      if (volumeOut.length === 0) error("no_volume_out", "No volume wire leaves this demand card, so the route has no start.");
      if (!isNumber(data.unitPriceCents)) note("unknown_price", "Selling price per unit is unknown.");
    } else if (data.family === "economics") {
      if (volumeIn.length === 0) error("no_volume_in", "No volume wire reaches the outcome card.");
      if (!isNumber(data.fixedWeeklyCents)) note("unknown_fixed_cost", "Fixed weekly cost is unknown.");
      const variable = resolveVariableCost(data);
      if (variable.basis === "unknown" || variable.basis === "legacy_unspecified") {
        note("unknown_variable_cost", "Per-unit variable cost is unknown.");
      }
    } else if (data.family === "decision") {
      if (volumeIn.length === 0) error("no_volume_in", "No volume wire comes into this split.");
      if (!volumeOut.some((edge) => edge.sourceHandle === "standard_out")) {
        error("standard_arm_unwired", "The standard arm has no wire.");
      }
      if (!volumeOut.some((edge) => edge.sourceHandle === "exception_out")) {
        error("exception_arm_unwired", "The exception arm has no wire.");
      }
      if (!isNumber(data.standardCases) || !isNumber(data.exceptionCases)) {
        note("unknown_case_counts", "Case counts for the two arms are not both recorded.");
      }
    } else if (data.family === "evidence") {
      const review = data.review ?? "assumed";
      if (review !== "supported") note("claim_not_supported", `The claim is ${review}, not supported by a reviewer.`);
      if (!outgoingEdges.some((edge) => edge.relation === "attaches_evidence")) {
        note("evidence_unattached", "This claim is not attached to any step.");
      }
    }
    // Errors read before notes; within a kind the rule order above is kept.
    issues.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1));

    const unique = (ids: string[]) => [...new Set(ids)].sort(byRank);
    const neighbours = {
      upstream: unique(volumeIn.map((edge) => edge.source)),
      downstream: unique(volumeOut.map((edge) => edge.target)),
      sources: unique(
        incomingEdges.filter((edge) => edge.relation === "attaches_evidence").map((edge) => edge.source),
      ),
      attachedTo: unique(
        outgoingEdges.filter((edge) => edge.relation === "attaches_evidence").map((edge) => edge.target),
      ),
      related: unique(
        [...incomingEdges.map((edge) => ({ edge, other: edge.source })), ...outgoingEdges.map((edge) => ({ edge, other: edge.target }))]
          .filter(({ edge }) => edge.relation !== "flows_to" && edge.relation !== "attaches_evidence")
          .map(({ other }) => other),
      ),
    };

    const unit = unitOf(node, flowUnit);
    const label = labelOf(node);
    const first = issues[0] ?? null;
    const description =
      `${FAMILY_WORD[data.family]} ${label}` +
      (unit ? `, unit ${unit}` : "") +
      `. ${volumeIn.length} volume in, ${volumeOut.length} volume out.` +
      (first ? ` Issue: ${first.text}` : " No open issue.");

    return {
      id,
      index,
      family: data.family,
      title: titleOf(node),
      label,
      unit,
      incoming,
      outgoing,
      issue: first,
      issues,
      neighbours,
      description,
    };
  });

  return { rows, general };
}

/** The ordered outline rows. Use `buildOutlineModel` for the general diagnostics too. */
export function buildOutline(
  nodes: BoardNode[],
  edges: BoardEdge[],
  projection?: OutlineProjection | null,
): OutlineRow[] {
  return buildOutlineModel(nodes, edges, projection).rows;
}
