import type { BoardEdge, BoardNode, ContextLabel, Provenance, Relation } from "./types";

/**
 * The visual difference between a baseline board and a branch (UX-05): which
 * cards and wires were added, removed or changed, which resource pools those
 * changes touch, and which assumptions moved. Positions, selection and measured
 * sizes are never differences.
 */

export type DiffGraph = { nodes: BoardNode[]; edges: BoardEdge[] };

export type NodeRef = { id: string; title: string; family: string };

export type FieldDelta = { field: string; before: unknown; after: unknown };

export type NodeChange = NodeRef & {
  /** Sorted names of the fields that differ (data fields, or `family`). */
  fields: string[];
  deltas: FieldDelta[];
};

export type EdgeRef = {
  /** A stable identity: relation, ends and, for a context wire, its label. */
  key: string;
  id: string;
  relation: Relation;
  source: string;
  target: string;
  sourceHandle: string | null;
  targetHandle: string | null;
  contextLabel?: ContextLabel;
  /** "Source → Target (volume)". */
  text: string;
};

export type EdgeChange = EdgeRef & { fields: string[] };

export type AssumptionChange = {
  nodeId: string;
  title: string;
  kind: "value" | "provenance" | "review" | "gate";
  field: string;
  before: unknown;
  after: unknown;
};

/**
 * W5c.1: what the canvas prints on one card while a trial is open. It is a
 * reading of the diff, never saved and never part of a card's data on disk.
 */
export type DiffMark = {
  status: "added" | "changed";
  /** The fields that differ, for "Changed · 2 fields". */
  fields?: string[];
};

export type GraphDiff = {
  nodes: { added: NodeRef[]; removed: NodeRef[]; changed: NodeChange[] };
  edges: { added: EdgeRef[]; removed: EdgeRef[]; changed: EdgeChange[] };
  /** Pool ids whose load or capacity the changes can move, sorted. */
  affectedResources: string[];
  changedAssumptions: AssumptionChange[];
  isEmpty: boolean;
};

const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => compare(left, right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const same = (left: unknown, right: unknown) => canonical(left) === canonical(right);

function titleOf(node: BoardNode): string {
  const title = node.data.title;
  return typeof title === "string" && title.trim() ? title : node.id;
}

const refOf = (node: BoardNode): NodeRef => ({ id: node.id, title: titleOf(node), family: node.data.family });

const DEFAULT_HANDLES: Record<Relation, [string, string]> = {
  flows_to: ["volume_out", "volume_in"],
  uses_resource: ["resource_out", "resource_in"],
  attaches_evidence: ["evidence_out", "evidence_in"],
  targets: ["action_out", "action_in"],
  context: ["context_out", "context_in"],
};

const RELATION_WORD: Record<Relation, string> = {
  flows_to: "volume",
  uses_resource: "minutes",
  attaches_evidence: "claim",
  targets: "action",
  context: "context",
};

function edgeKey(edge: BoardEdge): string {
  return [
    edge.relation,
    edge.source,
    edge.target,
    edge.relation === "context" ? (edge.contextLabel ?? "information") : "",
  ].join("|");
}

function edgeHandles(edge: BoardEdge): [string, string] {
  const defaults = DEFAULT_HANDLES[edge.relation] ?? ["", ""];
  return [edge.sourceHandle ?? defaults[0], edge.targetHandle ?? defaults[1]];
}

function edgeRef(edge: BoardEdge, nodes: BoardNode[]): EdgeRef {
  const title = (id: string) => {
    const node = nodes.find((candidate) => candidate.id === id);
    return node ? titleOf(node) : id;
  };
  const [sourceHandle, targetHandle] = edgeHandles(edge);
  const word =
    edge.relation === "context" ? `context: ${edge.contextLabel ?? "information"}` : RELATION_WORD[edge.relation];
  return {
    key: edgeKey(edge),
    id: edge.id,
    relation: edge.relation,
    source: edge.source,
    target: edge.target,
    sourceHandle,
    targetHandle,
    ...(edge.contextLabel ? { contextLabel: edge.contextLabel } : {}),
    text: `${title(edge.source)} → ${title(edge.target)} (${word})`,
  };
}

/** Fields that change a pool's load or capacity. */
const LOAD_FIELDS = new Set([
  "activeSeconds",
  "setupSeconds",
  "batchSize",
  "reworkBps",
  "resourceId",
  "availableSeconds",
  "standardCases",
  "exceptionCases",
  "missingCases",
  "observedCases",
  "order",
  "missing",
  "holdGate",
  "holdPlacement",
  "requestedUnits",
]);

function poolOfConstraint(node: BoardNode): string {
  return node.data.resourceId ?? node.id;
}

function dataDeltas(before: BoardNode, after: BoardNode): FieldDelta[] {
  const deltas: FieldDelta[] = [];
  if (before.data.family !== after.data.family) {
    deltas.push({ field: "family", before: before.data.family, after: after.data.family });
  }
  const keys = new Set([...Object.keys(before.data), ...Object.keys(after.data)]);
  keys.delete("family");
  for (const key of [...keys].sort(compare)) {
    if (!same(before.data[key], after.data[key])) {
      deltas.push({ field: key, before: before.data[key], after: after.data[key] });
    }
  }
  return deltas;
}

const NOT_OBSERVED = (value: Provenance | undefined): boolean => value !== undefined && value !== "observed";

function assumptionChanges(before: BoardNode, after: BoardNode, deltas: FieldDelta[]): AssumptionChange[] {
  const out: AssumptionChange[] = [];
  const nodeId = after.id;
  const title = titleOf(after);
  const beforeProv = before.data.provenance ?? {};
  const afterProv = after.data.provenance ?? {};
  for (const field of new Set([...Object.keys(beforeProv), ...Object.keys(afterProv)])) {
    if (beforeProv[field] !== afterProv[field]) {
      out.push({ nodeId, title, kind: "provenance", field, before: beforeProv[field] ?? null, after: afterProv[field] ?? null });
    }
  }
  for (const delta of deltas) {
    if (delta.field === "provenance") continue;
    if (delta.field === "review") {
      out.push({ nodeId, title, kind: "review", field: "review", before: delta.before ?? null, after: delta.after ?? null });
      continue;
    }
    if (delta.field === "gates") {
      const gateBefore = new Map((before.data.gates ?? []).map((gate) => [gate.id, gate.state]));
      const gateAfter = new Map((after.data.gates ?? []).map((gate) => [gate.id, gate.state]));
      for (const id of [...new Set([...gateBefore.keys(), ...gateAfter.keys()])].sort(compare)) {
        if (gateBefore.get(id) !== gateAfter.get(id)) {
          out.push({ nodeId, title, kind: "gate", field: `gates.${id}`, before: gateBefore.get(id) ?? null, after: gateAfter.get(id) ?? null });
        }
      }
      continue;
    }
    // A value is an assumption when either side marks the field as not observed.
    if (NOT_OBSERVED(beforeProv[delta.field]) || NOT_OBSERVED(afterProv[delta.field])) {
      out.push({ nodeId, title, kind: "value", field: delta.field, before: delta.before ?? null, after: delta.after ?? null });
    }
  }
  return out;
}

export function graphDiff(base: DiffGraph, branch: DiffGraph): GraphDiff {
  const baseNodes = new Map(base.nodes.map((node) => [node.id, node]));
  const branchNodes = new Map(branch.nodes.map((node) => [node.id, node]));

  const added = branch.nodes.filter((node) => !baseNodes.has(node.id)).map(refOf);
  const removed = base.nodes.filter((node) => !branchNodes.has(node.id)).map(refOf);
  const changed: NodeChange[] = [];
  const assumptions: AssumptionChange[] = [];
  const affected = new Set<string>();

  // The pool a process draws from, by its resource field and its resource wires.
  const poolsOf = (graph: DiffGraph, node: BoardNode): string[] => {
    const pools = new Set<string>();
    if (node.data.resourceId) pools.add(node.data.resourceId);
    for (const edge of graph.edges) {
      if (edge.relation !== "uses_resource" || edge.target !== node.id) continue;
      const source = graph.nodes.find((candidate) => candidate.id === edge.source);
      if (source && source.data.family === "constraint") pools.add(poolOfConstraint(source));
    }
    return [...pools];
  };

  for (const node of branch.nodes) {
    const before = baseNodes.get(node.id);
    if (!before) continue;
    const deltas = dataDeltas(before, node);
    if (deltas.length === 0) continue;
    changed.push({ ...refOf(node), fields: deltas.map((delta) => delta.field), deltas });
    assumptions.push(...assumptionChanges(before, node, deltas));
    const touchesLoad = deltas.some((delta) => LOAD_FIELDS.has(delta.field) || delta.field === "family");
    if (touchesLoad) {
      if (before.data.family === "constraint") affected.add(poolOfConstraint(before));
      if (node.data.family === "constraint") affected.add(poolOfConstraint(node));
      if (before.data.family === "process") poolsOf(base, before).forEach((pool) => affected.add(pool));
      if (node.data.family === "process") poolsOf(branch, node).forEach((pool) => affected.add(pool));
      // Volume and case counts load every pool the route reaches.
      if (node.data.family === "demand" || node.data.family === "decision") {
        for (const candidate of [...base.nodes, ...branch.nodes]) {
          if (candidate.data.family === "constraint") affected.add(poolOfConstraint(candidate));
        }
      }
    }
  }
  for (const ref of added) {
    const node = branchNodes.get(ref.id) as BoardNode;
    if (node.data.family === "constraint") affected.add(poolOfConstraint(node));
    if (node.data.family === "process") poolsOf(branch, node).forEach((pool) => affected.add(pool));
  }
  for (const ref of removed) {
    const node = baseNodes.get(ref.id) as BoardNode;
    if (node.data.family === "constraint") affected.add(poolOfConstraint(node));
    if (node.data.family === "process") poolsOf(base, node).forEach((pool) => affected.add(pool));
  }

  const baseEdges = new Map(base.edges.map((edge) => [edgeKey(edge), edge]));
  const branchEdges = new Map(branch.edges.map((edge) => [edgeKey(edge), edge]));
  const edgesAdded = branch.edges.filter((edge) => !baseEdges.has(edgeKey(edge))).map((edge) => edgeRef(edge, branch.nodes));
  const edgesRemoved = base.edges.filter((edge) => !branchEdges.has(edgeKey(edge))).map((edge) => edgeRef(edge, base.nodes));
  const edgesChanged: EdgeChange[] = [];
  for (const edge of branch.edges) {
    const before = baseEdges.get(edgeKey(edge));
    if (!before) continue;
    const [beforeSource, beforeTarget] = edgeHandles(before);
    const [afterSource, afterTarget] = edgeHandles(edge);
    const fields: string[] = [];
    if (beforeSource !== afterSource) fields.push("sourceHandle");
    if (beforeTarget !== afterTarget) fields.push("targetHandle");
    if (fields.length > 0) edgesChanged.push({ ...edgeRef(edge, branch.nodes), fields });
  }

  // A wire that carries volume or minutes moves the pools of the steps it touches.
  const touchEdge = (edge: BoardEdge, graph: DiffGraph) => {
    if (edge.relation !== "flows_to" && edge.relation !== "uses_resource") return;
    for (const id of [edge.source, edge.target]) {
      const node = graph.nodes.find((candidate) => candidate.id === id);
      if (!node) continue;
      if (node.data.family === "process") poolsOf(graph, node).forEach((pool) => affected.add(pool));
      if (node.data.family === "constraint") affected.add(poolOfConstraint(node));
    }
  };
  for (const edge of [...edgesAdded, ...edgesChanged].map((ref) => branchEdges.get(ref.key) as BoardEdge)) touchEdge(edge, branch);
  for (const edge of edgesRemoved.map((ref) => baseEdges.get(ref.key) as BoardEdge)) touchEdge(edge, base);

  const order = (list: NodeRef[]) => list.sort((a, b) => compare(a.id, b.id));
  const isEmpty =
    added.length + removed.length + changed.length + edgesAdded.length + edgesRemoved.length + edgesChanged.length === 0;
  return {
    nodes: {
      added: order(added),
      removed: order(removed),
      changed: changed.sort((a, b) => compare(a.id, b.id)),
    },
    edges: {
      added: edgesAdded.sort((a, b) => compare(a.key, b.key)),
      removed: edgesRemoved.sort((a, b) => compare(a.key, b.key)),
      changed: edgesChanged.sort((a, b) => compare(a.key, b.key)),
    },
    affectedResources: [...affected].sort(compare),
    changedAssumptions: assumptions.sort(
      (a, b) => compare(a.nodeId, b.nodeId) || compare(a.kind, b.kind) || compare(a.field, b.field),
    ),
    isEmpty,
  };
}
