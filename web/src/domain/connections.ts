import type { BoardEdge, BoardNode, ContextLabel, Family, Relation } from "./types";

export type ConnectionCheck =
  | { ok: true; sourceHandle: string; targetHandle: string }
  | { ok: false; message: string };

const HANDLES: Record<Relation, { sourceHandle: string; targetHandle: string }> = {
  flows_to: { sourceHandle: "volume_out", targetHandle: "volume_in" },
  uses_resource: { sourceHandle: "resource_out", targetHandle: "resource_in" },
  attaches_evidence: { sourceHandle: "evidence_out", targetHandle: "evidence_in" },
  targets: { sourceHandle: "action_out", targetHandle: "action_in" },
  context: { sourceHandle: "context_out", targetHandle: "context_in" },
};

const FROM_HANDLES: Record<string, Relation> = {
  "volume_out->volume_in": "flows_to",
  "standard_out->volume_in": "flows_to",
  "exception_out->volume_in": "flows_to",
  "resource_out->resource_in": "uses_resource",
  "evidence_out->evidence_in": "attaches_evidence",
  "action_out->action_in": "targets",
  "context_out->context_in": "context",
};

export function relationForHandles(
  sourceHandle: string | null | undefined,
  targetHandle: string | null | undefined,
): Relation | null {
  return FROM_HANDLES[`${sourceHandle ?? ""}->${targetHandle ?? ""}`] ?? null;
}

function label(node: BoardNode): string {
  return `“${node.data.title}”`;
}

function familyOf(node: BoardNode): Family {
  return node.data.family;
}

/**
 * The one boundary where two arms may meet: the outcome (economics) card of a
 * routed week. A routed split sends a standard and an exception arm, and both
 * end at the same outcome boundary; that merge is the model, not a second
 * incoming wire into a step. A serial board keeps the one-incoming rule, and a
 * non-step source cannot use the exception.
 */
function allowsOutcomeMerge(
  nodes: BoardNode[],
  edges: BoardEdge[],
  target: BoardNode,
  sourceFamily: Family,
): boolean {
  if (!nodes.some((node) => node.data.family === "decision")) return false;
  if (target.data.family === "process") {
    if (sourceFamily !== "process") return false;
    const incomingEdges = edges.filter(
      (edge) => edge.relation === "flows_to" && edge.target === target.id,
    );
    if (incomingEdges.length === 0) return true;
    if (incomingEdges.length >= 2) return false;
    const other = nodes.find((node) => node.id === incomingEdges[0].source);
    return Boolean(other && other.data.family === "process");
  }
  if (target.data.family !== "economics") return false;
  if (sourceFamily !== "process" && sourceFamily !== "decision") return false;
  const incomingEdges = edges.filter(
    (edge) => edge.relation === "flows_to" && edge.target === target.id,
  );
  if (incomingEdges.length === 0) return true;
  if (incomingEdges.length >= 2) return false;
  const other = nodes.find((node) => node.id === incomingEdges[0].source);
  return Boolean(other && (other.data.family === "process" || other.data.family === "decision"));
}

/**
 * The connection contract. A wire is rejected with the reason a person can act
 * on, and the old edge stays where it was. Volume is the only relation that can
 * carry a quantity; evidence, pools and action chips never do.
 */
export function validateConnection(
  nodes: BoardNode[],
  edges: BoardEdge[],
  attempt: {
    sourceId: string;
    targetId: string;
    relation: Relation;
    contextLabel?: ContextLabel;
    /** A decision must name its arm; ordinary cards use their one volume port. */
    sourceHandle?: string;
  },
): ConnectionCheck {
  const source = nodes.find((node) => node.id === attempt.sourceId);
  const target = nodes.find((node) => node.id === attempt.targetId);
  if (!source || !target) {
    return { ok: false, message: "That connection refers to a card that is no longer here." };
  }
  if (source.id === target.id) {
    return { ok: false, message: "A card cannot wire to itself. Add a separate step instead." };
  }

  const sourceFamily = familyOf(source);
  const targetFamily = familyOf(target);

  if (attempt.relation === "flows_to") {
    if (sourceFamily === "decision") {
      if (targetFamily !== "process" && targetFamily !== "economics") {
        return {
          ok: false,
          message: "A split sends cases to a process step or the outcome boundary, not to a card kind.",
        };
      }
      const explicit =
        attempt.sourceHandle === "standard_out" || attempt.sourceHandle === "exception_out"
          ? attempt.sourceHandle
          : null;
      const port =
        explicit ??
        (["standard_out", "exception_out"] as const).find(
          (candidate) => !edges.some((edge) => edge.relation === "flows_to" && edge.source === source.id && edge.sourceHandle === candidate),
        );
      if (!port) {
        return {
          ok: false,
          message: "Both arms of this split already carry a wire. Remove one before adding another.",
        };
      }
      if (
        explicit &&
        edges.some(
          (edge) =>
            edge.relation === "flows_to" &&
            edge.source === source.id &&
            edge.sourceHandle === explicit,
        )
      ) {
        return {
          ok: false,
          message: `The ${explicit === "standard_out" ? "standard" : "exception"} arm of this split already carries a wire. Remove it before adding another.`,
        };
      }
      const incoming = edges.find((edge) => edge.relation === "flows_to" && edge.target === target.id);
      if (incoming && !allowsOutcomeMerge(nodes, edges, target, sourceFamily)) {
        return {
          ok: false,
          message: `${label(target)} already receives volume from ${label(nodes.find((node) => node.id === incoming.source) ?? target)}. An arm takes a card with no volume-in wire.`,
        };
      }
      return { ok: true, sourceHandle: port, targetHandle: "volume_in" };
    }
    if (attempt.sourceHandle && attempt.sourceHandle !== "volume_out") {
      return {
        ok: false,
        message: "Only a split has standard_out or exception_out; an ordinary step has one volume port.",
      };
    }
    if (targetFamily === "decision") {
      const incoming = edges.find((edge) => edge.relation === "flows_to" && edge.target === target.id);
      if (incoming) {
        return {
          ok: false,
          message: "A split has one incoming path. Remove the existing wire first.",
        };
      }
    }
    if (sourceFamily === "evidence") {
      return { ok: false, message: "Evidence carries a claim, not volume. Attach it with an evidence wire." };
    }
    if (sourceFamily === "constraint") {
      return { ok: false, message: "A constraint supplies minutes, not orders. Use a resource wire." };
    }
    if (sourceFamily === "action") {
      return { ok: false, message: "An action chip cannot produce volume. Use an action wire." };
    }
    if (sourceFamily === "economics") {
      return { ok: false, message: "The economics card is the end of the route; it has no volume out." };
    }
    if (targetFamily === "demand") {
      return { ok: false, message: "Volume flows forward from demand; a demand card cannot receive a volume wire." };
    }
    if (targetFamily === "constraint") {
      return { ok: false, message: "A capacity card is not a step. Send volume to a process or the economics card." };
    }
    if (targetFamily === "evidence" || targetFamily === "action") {
      return { ok: false, message: "Volume ends at the economics card, not at an evidence or action card." };
    }
    const outgoing = edges.find((edge) => edge.relation === "flows_to" && edge.source === source.id);
    if (outgoing && !(targetFamily === "economics" && sourceFamily === "process")) {
      const other = nodes.find((node) => node.id === outgoing.target);
      return {
        ok: false,
        message: `${label(source)} already sends its volume to ${other ? label(other) : "another step"}. Remove that wire first.`,
      };
    }
    const incoming = edges.find((edge) => edge.relation === "flows_to" && edge.target === target.id);
    if (incoming && !allowsOutcomeMerge(nodes, edges, target, sourceFamily)) {
      const other = nodes.find((node) => node.id === incoming.source);
      return {
        ok: false,
        message: `${label(target)} already receives volume from ${other ? label(other) : "another card"}. A step takes one incoming wire.`,
      };
    }
  }

  if (attempt.relation === "context") {
    const annotatable = new Set<Family>(["demand", "process", "constraint", "economics"]);
    if (!annotatable.has(sourceFamily) || !annotatable.has(targetFamily)) {
      return {
        ok: false,
        message:
          "A context wire annotates operating cards with money, information, material or decision rights; evidence and action cards are attached by their own wire.",
      };
    }
  }

  if (attempt.relation === "uses_resource") {
    if (sourceFamily !== "constraint") {
      return { ok: false, message: "Only a capacity card supplies minutes to a process." };
    }
    if (targetFamily !== "process") {
      return { ok: false, message: "A capacity card attaches to a process, not to demand or economics." };
    }
  }

  if (attempt.relation === "attaches_evidence") {
    if (sourceFamily !== "evidence") {
      return { ok: false, message: "Only an evidence card can attach a claim." };
    }
    if (!["demand", "process", "economics"].includes(targetFamily)) {
      return { ok: false, message: "A claim attaches to a demand, process or economics card." };
    }
  }

  if (attempt.relation === "targets") {
    if (sourceFamily !== "action") {
      return { ok: false, message: "Only an action chip targets a card." };
    }
    if (targetFamily === "action") {
      return { ok: false, message: "An action chip targets a work card, not another action." };
    }
  }

  const duplicate = edges.find(
    (edge) =>
      edge.relation === attempt.relation &&
      edge.source === attempt.sourceId &&
      edge.target === attempt.targetId &&
      (attempt.relation !== "context" ||
        (edge.contextLabel ?? "information") === (attempt.contextLabel ?? "information")),
  );
  if (duplicate) {
    return { ok: false, message: "That wire already exists." };
  }

  if (attempt.relation === "uses_resource" &&
      edges.some((edge) => edge.relation === "uses_resource" && edge.target === target.id)) {
    return { ok: false, message: "This step already has a capacity wire. Remove it before choosing another pool." };
  }

  return { ok: true, ...HANDLES[attempt.relation] };
}

/**
 * The word the connection contract uses for each relation: a wire is a volume,
 * minutes, claim, action or context wire. The wire list and the pin names read
 * this one table instead of spelling the word again (W4c).
 */
export const RELATION_WORD: Record<Relation, string> = {
  flows_to: "volume",
  uses_resource: "minutes",
  attaches_evidence: "claim",
  targets: "action",
  context: "context",
};

export function edgeLabel(edge: BoardEdge, nodes: BoardNode[]): string {
  const source = nodes.find((node) => node.id === edge.source)?.data.title ?? edge.source;
  const target = nodes.find((node) => node.id === edge.target)?.data.title ?? edge.target;
  return wireText(edge, source, target);
}

/** Aligned with the wire list, not keyed by edge ID. Keep the first card
 * on duplicate IDs, exactly as the single-wire lookup does. */
export function edgeLabels(edges: BoardEdge[], nodes: BoardNode[]): string[] {
  const titles = new Map<string, string>();
  for (const { id, data } of nodes) {
    if (!titles.has(id)) titles.set(id, data.title ?? id);
  }
  return edges.map((edge) => wireText(
    edge, titles.get(edge.source) ?? edge.source, titles.get(edge.target) ?? edge.target,
  ));
}

function wireText(edge: BoardEdge, source: string, target: string): string {
  const relation =
    edge.relation === "context"
      ? `context: ${edge.contextLabel ?? "information"}`
      : RELATION_WORD[edge.relation] ?? "targets";
  return `${source} → ${target} (${relation})`;
}

/** Which side of a wire a pin sits on, and the relation the contract allows there. */
const PIN: Record<string, { relation: Relation; direction: "in" | "out" }> = (() => {
  const pins: Record<string, { relation: Relation; direction: "in" | "out" }> = {};
  for (const [pair, relation] of Object.entries(FROM_HANDLES)) {
    const [source, target] = pair.split("->");
    pins[source] = { relation, direction: "out" };
    pins[target] = { relation, direction: "in" };
  }
  return pins;
})();

/** The relation and direction one pin id carries, or null for a decorative handle. */
export function pinInfo(handleId: string): { relation: Relation; direction: "in" | "out" } | null {
  return PIN[handleId] ?? null;
}

/**
 * The accessible name of one pin: the relation it carries, the direction, and
 * the card at the other end when a wire already reaches it (W4c).
 * "Volume out, to Print labels" / "Volume in, from Shelf-label orders".
 * A split names its arm, so its two volume pins are not both "Volume out".
 */
export function pinLabel(handleId: string, counterpart: string | null): string | null {
  const pin = PIN[handleId];
  if (!pin) return null;
  const word = RELATION_WORD[pin.relation];
  const arm =
    handleId === "standard_out"
      ? " (standard arm)"
      : handleId === "exception_out"
        ? " (exception arm)"
        : "";
  const label = `${word} ${pin.direction}${arm}`;
  const prefix = `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
  if (!counterpart) return prefix;
  return `${prefix}, ${pin.direction === "out" ? "to" : "from"} ${counterpart}`;
}

const NO_PINS: Record<string, string> = {};

/**
 * The named pins of every card that already carries a wire, memoised on the
 * nodes and edges arrays, and each card keeps the same object while its own
 * pins are unchanged. A drag frame replaces every node object; without that
 * per-card identity a move would re-render every card just to rename a pin.
 */
let pinNodes: BoardNode[] | null = null;
let pinEdges: BoardEdge[] | null = null;
let pinsByNode = new Map<string, Record<string, string>>();

function samePins(left: Record<string, string>, right: Record<string, string>): boolean {
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => left[key] === right[key]);
}

function computePins(nodes: BoardNode[], edges: BoardEdge[]): Map<string, Record<string, string>> {
  const titles = new Map(
    nodes.map((node) => [node.id, node.data.title?.trim() ? node.data.title : node.id]),
  );
  const counterparts = new Map<string, Map<string, Set<string>>>();
  const add = (nodeId: string, handleId: string | null | undefined, other: string) => {
    if (!handleId) return;
    const perNode = counterparts.get(nodeId) ?? new Map<string, Set<string>>();
    const others = perNode.get(handleId) ?? new Set<string>();
    others.add(other);
    perNode.set(handleId, others);
    counterparts.set(nodeId, perNode);
  };
  for (const edge of edges) {
    const sourceTitle = titles.get(edge.source);
    const targetTitle = titles.get(edge.target);
    if (!sourceTitle || !targetTitle) continue;
    add(edge.source, edge.sourceHandle ?? HANDLES[edge.relation]?.sourceHandle, targetTitle);
    add(edge.target, edge.targetHandle ?? HANDLES[edge.relation]?.targetHandle, sourceTitle);
  }
  const next = new Map<string, Record<string, string>>();
  for (const node of nodes) {
    const named: Record<string, string> = {};
    for (const [handleId, others] of counterparts.get(node.id) ?? []) {
      const label = pinLabel(handleId, [...others].sort().join(", "));
      if (label) named[handleId] = label;
    }
    const before = pinsByNode.get(node.id);
    next.set(node.id, before && samePins(before, named) ? before : named);
  }
  return next;
}

/**
 * The accessible names of one card's wired pins, keyed by handle id. A pin with
 * no wire is not in the map; the card falls back to `pinLabel(id, null)`, so
 * every pin is named whether or not it is connected (W4c).
 */
export function handleNamesFor(
  nodes: BoardNode[],
  edges: BoardEdge[],
  nodeId: string,
): Record<string, string> {
  if (pinNodes !== nodes || pinEdges !== edges) {
    pinNodes = nodes;
    pinEdges = edges;
    pinsByNode = computePins(nodes, edges);
  }
  return pinsByNode.get(nodeId) ?? NO_PINS;
}
