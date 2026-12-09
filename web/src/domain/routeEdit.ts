import { relationForHandles, validateConnection } from "./connections";
import type { BoardEdge, BoardNode, ContextLabel, Relation } from "./types";

/**
 * Route-editing plans (UX-03). Every gesture (drag, click-click, the two-select
 * form, the insertion menu) asks this module for a plan and then applies it
 * once, so one input mode cannot accept a wire another refuses. A plan is plain
 * data and nothing here mutates the graph it was given.
 */

export type RouteGraph = { nodes: BoardNode[]; edges: BoardEdge[] };

export type RoutePlan = {
  ok: true;
  addNodes: BoardNode[];
  removeEdges: string[];
  addEdges: BoardEdge[];
  /** The card to select after the plan is applied, when there is one. */
  selectId: string | null;
  /** One sentence for the preview and the live announcement. */
  summary: string;
  /** Before/after wire lines for a preview that rewires several ports. */
  preview: { before: string[]; after: string[] };
};

export type RejectionReason =
  | "unknown_card"
  | "unknown_wire"
  | "not_volume_wire"
  | "wrong_card_kind"
  | "duplicate_card"
  | "one_split"
  | "handle_mismatch"
  | "invalid_connection";

export type LegalTarget = {
  nodeId: string;
  title: string;
  /** The pin on that card the connection would use. */
  handle: string;
  relation: Relation;
  /** `to`: this card receives the wire. `from`: this card sends it. */
  direction: "to" | "from";
};

export type RouteRejection = {
  ok: false;
  reason: RejectionReason;
  /** The validator's own explanation of the incompatibility. */
  message: string;
  source: { id: string; title: string } | null;
  target: { id: string; title: string } | null;
  relation: Relation | null;
  sourceHandle: string | null;
  targetHandle: string | null;
  /** Cards the same pin may legally reach right now, so the next move is concrete. */
  legal: LegalTarget[];
};

export type PlanResult = RoutePlan | RouteRejection;

export type Pin = { nodeId: string; handle: string };

const SOURCE_PINS: Record<string, Relation> = {
  volume_out: "flows_to",
  standard_out: "flows_to",
  exception_out: "flows_to",
  resource_out: "uses_resource",
  evidence_out: "attaches_evidence",
  action_out: "targets",
  context_out: "context",
};

const TARGET_PINS: Record<string, Relation> = {
  volume_in: "flows_to",
  resource_in: "uses_resource",
  evidence_in: "attaches_evidence",
  action_in: "targets",
  context_in: "context",
};

const TARGET_HANDLE: Record<Relation, string> = {
  flows_to: "volume_in",
  uses_resource: "resource_in",
  attaches_evidence: "evidence_in",
  targets: "action_in",
  context: "context_in",
};

const SOURCE_HANDLE: Record<Relation, string> = {
  flows_to: "volume_out",
  uses_resource: "resource_out",
  attaches_evidence: "evidence_out",
  targets: "action_out",
  context: "context_out",
};

const PIN_WORDS: Record<string, string> = {
  volume_out: "volume out",
  standard_out: "standard arm",
  exception_out: "exception arm",
  resource_out: "minutes out",
  evidence_out: "claim out",
  action_out: "action out",
  context_out: "context out",
  volume_in: "volume in",
  resource_in: "minutes in",
  evidence_in: "claim in",
  action_in: "action in",
  context_in: "context in",
};

const MAX_LEGAL = 8;

function nodeTitle(node: BoardNode | undefined, fallback = "a card"): string {
  const title = node?.data.title;
  return typeof title === "string" && title.trim() ? title : (node?.id ?? fallback);
}

function ref(node: BoardNode | undefined): { id: string; title: string } | null {
  return node ? { id: node.id, title: nodeTitle(node) } : null;
}

/** The wire id the store gives a connection, so every gesture saves the same content. */
export function wireId(
  relation: Relation,
  sourceId: string,
  targetId: string,
  contextLabel?: ContextLabel,
): string {
  return `wire-${relation}-${sourceId}-${targetId}${
    relation === "context" ? `-${contextLabel ?? "information"}` : ""
  }`;
}

function wireLine(edge: BoardEdge, nodes: BoardNode[]): string {
  const title = (id: string) => nodeTitle(nodes.find((node) => node.id === id), id);
  const pin = (handle: string | null | undefined, relation: Relation) =>
    PIN_WORDS[handle ?? SOURCE_HANDLE[relation]] ?? relation;
  return `${title(edge.source)} (${pin(edge.sourceHandle, edge.relation)}) → ${title(edge.target)}`;
}

function uniqueId(base: string, taken: Set<string>): string {
  let id = base;
  let counter = 2;
  while (taken.has(id)) {
    id = `${base}-${counter}`;
    counter += 1;
  }
  taken.add(id);
  return id;
}

function reject(
  graph: RouteGraph,
  base: Omit<RouteRejection, "ok" | "legal" | "source" | "target"> & {
    sourceId?: string | null;
    targetId?: string | null;
  },
): RouteRejection {
  const source = graph.nodes.find((node) => node.id === base.sourceId);
  const target = graph.nodes.find((node) => node.id === base.targetId);
  let pin: Pin | null = null;
  if (source && base.sourceHandle && SOURCE_PINS[base.sourceHandle]) {
    pin = { nodeId: source.id, handle: base.sourceHandle };
  } else if (source && base.relation) {
    pin = { nodeId: source.id, handle: SOURCE_HANDLE[base.relation] };
  }
  if (source && pin && source.data.family === "decision" && base.relation === "flows_to") {
    // A split has no single volume port: judge it by its first free arm.
    if (pin.handle !== "standard_out" && pin.handle !== "exception_out") {
      const free = (["standard_out", "exception_out"] as const).find(
        (arm) => !graph.edges.some((edge) => edge.relation === "flows_to" && edge.source === source.id && edge.sourceHandle === arm),
      );
      pin = { nodeId: source.id, handle: free ?? "standard_out" };
    }
  }
  return {
    ok: false,
    reason: base.reason,
    message: base.message,
    source: ref(source),
    target: ref(target),
    relation: base.relation,
    sourceHandle: base.sourceHandle,
    targetHandle: base.targetHandle,
    legal: pin ? legalTargets(graph, pin).slice(0, MAX_LEGAL) : [],
  };
}

/**
 * Replace one volume wire with two and put a card between them, in one plan.
 * The old wire is removed *first* and both new wires are validated against the
 * edge list that results, so the card the wire used to feed is free to receive
 * again. If either new wire is refused nothing is planned.
 */
export function planInsert(graph: RouteGraph, edgeId: string, newNode: BoardNode): PlanResult {
  const edge = graph.edges.find((candidate) => candidate.id === edgeId);
  if (!edge) {
    return reject(graph, {
      reason: "unknown_wire",
      message: "That wire is no longer on the board.",
      relation: null,
      sourceHandle: null,
      targetHandle: null,
    });
  }
  const base = {
    sourceId: edge.source,
    targetId: edge.target,
    relation: edge.relation as Relation | null,
    sourceHandle: edge.sourceHandle ?? null,
    targetHandle: edge.targetHandle ?? null,
  };
  if (edge.relation !== "flows_to") {
    return reject(graph, {
      ...base,
      reason: "not_volume_wire",
      message: "Only a volume wire can take a step in the middle; minutes, claims and annotations do not carry cases.",
    });
  }
  if (graph.nodes.some((node) => node.id === newNode.id)) {
    return reject(graph, {
      ...base,
      reason: "duplicate_card",
      message: `A card with the id ${newNode.id} is already on the board.`,
    });
  }
  const family = newNode.data.family;
  if (family !== "process" && family !== "decision") {
    return reject(graph, {
      ...base,
      reason: "wrong_card_kind",
      message: "Only a process step or a split can sit on a volume wire.",
    });
  }
  if (family === "decision" && graph.nodes.some((node) => node.data.family === "decision")) {
    return reject(graph, {
      ...base,
      reason: "one_split",
      message: "This version models one split per week; edit the existing split instead.",
    });
  }

  const nodes = [...graph.nodes, newNode];
  const remaining = graph.edges.filter((candidate) => candidate.id !== edge.id);
  const taken = new Set(graph.edges.map((candidate) => candidate.id));
  taken.delete(edge.id);

  const first = validateConnection(nodes, remaining, {
    sourceId: edge.source,
    targetId: newNode.id,
    relation: "flows_to",
    ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}),
  });
  if (!first.ok) {
    return reject({ nodes, edges: remaining }, {
      reason: "invalid_connection",
      message: first.message,
      sourceId: edge.source,
      targetId: newNode.id,
      relation: "flows_to",
      sourceHandle: edge.sourceHandle ?? null,
      targetHandle: "volume_in",
    });
  }
  const incoming: BoardEdge = {
    id: uniqueId(`flow-add-${newNode.id}`, taken),
    source: edge.source,
    target: newNode.id,
    sourceHandle: first.sourceHandle,
    targetHandle: first.targetHandle,
    relation: "flows_to",
  };
  const second = validateConnection(nodes, [...remaining, incoming], {
    sourceId: newNode.id,
    targetId: edge.target,
    relation: "flows_to",
  });
  if (!second.ok) {
    return reject({ nodes, edges: [...remaining, incoming] }, {
      reason: "invalid_connection",
      message: second.message,
      sourceId: newNode.id,
      targetId: edge.target,
      relation: "flows_to",
      sourceHandle: family === "decision" ? "standard_out" : "volume_out",
      targetHandle: "volume_in",
    });
  }
  const outgoing: BoardEdge = {
    id: uniqueId(`flow-add-out-${newNode.id}`, taken),
    source: newNode.id,
    target: edge.target,
    sourceHandle: second.sourceHandle,
    targetHandle: second.targetHandle,
    relation: "flows_to",
  };

  const sourceTitle = nodeTitle(graph.nodes.find((node) => node.id === edge.source), edge.source);
  const targetTitle = nodeTitle(graph.nodes.find((node) => node.id === edge.target), edge.target);
  return {
    ok: true,
    addNodes: [newNode],
    removeEdges: [edge.id],
    addEdges: [incoming, outgoing],
    selectId: newNode.id,
    summary: `${nodeTitle(newNode)} inserted between ${sourceTitle} and ${targetTitle}.`,
    preview: {
      before: [wireLine(edge, graph.nodes)],
      after: [wireLine(incoming, nodes), wireLine(outgoing, nodes)],
    },
  };
}

/**
 * One connection through the same validator the form uses. A handle that does
 * not belong to the relation is refused rather than guessed; a decision card's
 * arm is forwarded, so dragging from `exception_out` does not take the first free
 * arm.
 */
export function planConnect(
  graph: RouteGraph,
  source: string,
  sourceHandle: string | null | undefined,
  target: string,
  targetHandle: string | null | undefined,
  relation: Relation,
  contextLabel?: ContextLabel,
): PlanResult {
  const base = {
    sourceId: source,
    targetId: target,
    relation,
    sourceHandle: sourceHandle ?? null,
    targetHandle: targetHandle ?? null,
  };
  const sourceNode = graph.nodes.find((node) => node.id === source);
  const targetNode = graph.nodes.find((node) => node.id === target);
  if (!sourceNode || !targetNode) {
    return reject(graph, {
      ...base,
      reason: "unknown_card",
      message: "That connection refers to a card that is no longer here.",
    });
  }
  if (sourceHandle || targetHandle) {
    const implied = relationForHandles(sourceHandle ?? SOURCE_HANDLE[relation], targetHandle ?? TARGET_HANDLE[relation]);
    if (implied !== relation) {
      return reject(graph, {
        ...base,
        reason: "handle_mismatch",
        message:
          implied === null
            ? `${PIN_WORDS[sourceHandle ?? ""] ?? sourceHandle ?? "That port"} cannot join ${PIN_WORDS[targetHandle ?? ""] ?? targetHandle ?? "that port"}; ports connect only to their own kind.`
            : `Those two ports carry a ${implied === "flows_to" ? "volume" : implied.replace("_", " ")} wire, not a ${relation.replace("_", " ")} wire.`,
      });
    }
  }
  if (
    relation === "flows_to" &&
    sourceNode.data.family === "decision" &&
    (sourceHandle === "standard_out" || sourceHandle === "exception_out") &&
    graph.edges.some((edge) => edge.relation === "flows_to" && edge.source === source && edge.sourceHandle === sourceHandle)
  ) {
    // validateConnection checks a free arm only when the caller names none.
    return reject(graph, {
      ...base,
      reason: "invalid_connection",
      message: `The ${sourceHandle === "standard_out" ? "standard" : "exception"} arm of this split already carries a wire. Remove it before adding another.`,
    });
  }
  const check = validateConnection(graph.nodes, graph.edges, {
    sourceId: source,
    targetId: target,
    relation,
    contextLabel,
    ...(sourceHandle ? { sourceHandle } : {}),
  });
  if (!check.ok) {
    return reject(graph, { ...base, reason: "invalid_connection", message: check.message });
  }
  const edge: BoardEdge = {
    id: wireId(relation, source, target, contextLabel),
    source,
    target,
    sourceHandle: check.sourceHandle,
    targetHandle: check.targetHandle,
    relation,
    ...(relation === "context" ? { contextLabel: contextLabel ?? "information" } : {}),
  };
  const after = [...graph.nodes];
  return {
    ok: true,
    addNodes: [],
    removeEdges: [],
    addEdges: [edge],
    selectId: null,
    summary: `Connected ${nodeTitle(sourceNode)} (${PIN_WORDS[check.sourceHandle] ?? check.sourceHandle}) to ${nodeTitle(targetNode)}.`,
    preview: { before: [], after: [wireLine(edge, after)] },
  };
}

/**
 * The cards a connection from (or to) this pin may legally reach. A source pin
 * (`volume_out`, `exception_out`, ...) returns the cards that can receive the
 * wire; a target pin (`volume_in`, ...) returns the cards that can send it. Each
 * candidate is checked with the real validator, so this list can never offer a
 * wire `planConnect` would refuse.
 */
export function legalTargets(graph: RouteGraph, pin: Pin): LegalTarget[] {
  const node = graph.nodes.find((candidate) => candidate.id === pin.nodeId);
  if (!node) return [];
  const isSource = pin.handle in SOURCE_PINS;
  const isTarget = pin.handle in TARGET_PINS;
  if (!isSource && !isTarget) return [];
  const relation = (isSource ? SOURCE_PINS[pin.handle] : TARGET_PINS[pin.handle]) as Relation;

  // A split owns the two arm pins; every other card has one volume port.
  if (isSource && relation === "flows_to") {
    const isSplit = node.data.family === "decision";
    const isArm = pin.handle === "standard_out" || pin.handle === "exception_out";
    if (isSplit !== isArm) return [];
  }

  const results: LegalTarget[] = [];
  const others = [...graph.nodes]
    .filter((candidate) => candidate.id !== node.id)
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  for (const other of others) {
    const check = isSource
      ? validateConnection(graph.nodes, graph.edges, {
          sourceId: node.id,
          targetId: other.id,
          relation,
          ...(relation === "flows_to" && node.data.family === "decision" ? { sourceHandle: pin.handle } : {}),
        })
      : validateConnection(graph.nodes, graph.edges, {
          sourceId: other.id,
          targetId: node.id,
          relation,
        });
    if (!check.ok) continue;
    results.push({
      nodeId: other.id,
      title: nodeTitle(other),
      handle: isSource ? check.targetHandle : check.sourceHandle,
      relation,
      direction: isSource ? "to" : "from",
    });
  }
  // A source pin on a split that already has a wire on that arm reaches nothing.
  if (isSource && node.data.family === "decision" && relation === "flows_to") {
    const taken = graph.edges.some(
      (edge) => edge.relation === "flows_to" && edge.source === node.id && edge.sourceHandle === pin.handle,
    );
    if (taken) return [];
  }
  return results;
}

function joinTitles(titles: string[]): string {
  const quoted = titles.map((title) => `“${title}”`);
  if (quoted.length <= 1) return quoted.join("");
  return `${quoted.slice(0, -1).join(", ")} or ${quoted[quoted.length - 1]}`;
}

/**
 * The sentence a person hears for a refused connection: who tried to connect to
 * whom, why the pair is incompatible, and one legal move to try instead. A plan
 * that succeeded describes itself.
 */
export function describeRejection(result: PlanResult): string {
  if (result.ok) return result.summary;
  const sourceName = result.source ? `“${result.source.title}”` : "that card";
  const targetName = result.target ? `“${result.target.title}”` : "the target";
  const pin = result.sourceHandle ? PIN_WORDS[result.sourceHandle] : null;
  const insertion =
    result.reason === "not_volume_wire" ||
    result.reason === "wrong_card_kind" ||
    result.reason === "duplicate_card" ||
    result.reason === "one_split" ||
    result.reason === "unknown_wire";
  const head = insertion
    ? "Cannot insert a card there."
    : result.source && result.target
      ? `Cannot connect ${sourceName}${pin ? ` (${pin})` : ""} to ${targetName}.`
      : "Cannot make that connection.";
  const reason = result.message.endsWith(".") ? result.message : `${result.message}.`;
  let next: string;
  if (result.reason === "unknown_card" || result.reason === "unknown_wire") {
    next = "Next: pick a card or wire that is still on the board.";
  } else if (result.reason === "not_volume_wire") {
    next = "Next: choose a volume wire to put a step in the middle.";
  } else if (result.reason === "wrong_card_kind") {
    next = "Next: insert a process step, or a split.";
  } else if (result.reason === "duplicate_card") {
    next = "Next: give the new card an unused id.";
  } else if (result.reason === "one_split") {
    next = "Next: edit the existing split, or insert a process step.";
  } else if (result.legal.length > 0) {
    const shown = result.legal.slice(0, 3).map((target) => target.title);
    const more = result.legal.length > shown.length ? `, or ${result.legal.length - shown.length} more` : "";
    next = `Next: connect ${sourceName}${pin ? ` (${pin})` : ""} to ${joinTitles(shown)}${more} instead.`;
  } else {
    next = `Next: remove a wire that blocks this port, or start from a different card than ${sourceName}.`;
  }
  return `${head} ${reason} ${next}`;
}

/** The graph after a plan: a pure helper for previews, tests and the store's apply step. */
export function applyPlan(graph: RouteGraph, plan: RoutePlan): RouteGraph {
  const removed = new Set(plan.removeEdges);
  return {
    nodes: [...graph.nodes, ...plan.addNodes],
    edges: [...graph.edges.filter((edge) => !removed.has(edge.id)), ...plan.addEdges],
  };
}
