import { hydrateDraft, type DraftCitation, type DraftPayload } from "./hydrate";
import { applyPreview, type MechanismPreview } from "./mechanisms";
import type { OperatorId } from "./operators";
import type { BoardEdge, BoardNode, CardData } from "./types";

/**
 * The accept path is one pure function, not a sequence of store mutations.
 *
 * A preview is a claim about a specific graph at a specific revision. Building
 * the complete candidate here — before any network call — lets the caller send
 * one graph to the transactional fork, so an edit made while the request is in
 * flight cannot change the parent revision the preview was judged against, and
 * a rejected fork leaves zero children behind.
 */

export type GraphSnapshot = {
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
  nextNodeNumber: number;
};

export type CandidateChange = {
  nodeId: string;
  title: string;
  field: string;
  before: string;
  after: string;
};

export type PreparedCandidate = {
  nodes: BoardNode[];
  edges: BoardEdge[];
  nextNodeNumber: number;
  requestedUnits: number;
  changes: CandidateChange[];
  addedSteps: number;
  addedEvidence: number;
  summary: string;
};

const FLOW = { sourceHandle: "volume_out", targetHandle: "volume_in" } as const;
const RESOURCE = { sourceHandle: "resource_out", targetHandle: "resource_in" } as const;

function cloneNodes(nodes: BoardNode[]): BoardNode[] {
  return nodes.map((node) => ({
    ...node,
    position: { ...node.position },
    data: { ...node.data },
  }));
}

function text(value: unknown): string {
  return value === null || value === undefined || value === "" ? "unknown" : String(value);
}

function diffNodes(
  before: BoardNode[],
  after: BoardNode[],
  fields: string[],
): CandidateChange[] {
  const changes: CandidateChange[] = [];
  for (const node of after) {
    const prior = before.find((candidate) => candidate.id === node.id);
    if (!prior) {
      changes.push({
        nodeId: node.id,
        title: node.data.title,
        field: "card",
        before: "absent",
        after: "added",
      });
      continue;
    }
    for (const field of fields) {
      const left = text((prior.data as Record<string, unknown>)[field]);
      const right = text((node.data as Record<string, unknown>)[field]);
      if (left !== right) {
        changes.push({ nodeId: node.id, title: node.data.title, field, before: left, after: right });
      }
    }
  }
  for (const node of before) {
    if (!after.some((candidate) => candidate.id === node.id)) {
      changes.push({
        nodeId: node.id,
        title: node.data.title,
        field: "card",
        before: "present",
        after: "removed",
      });
    }
  }
  return changes;
}

function uniqueEdge(taken: Set<string>, base: string): string {
  let id = base;
  let suffix = 1;
  while (taken.has(id)) {
    suffix += 1;
    id = `${base}-${suffix}`;
  }
  taken.add(id);
  return id;
}

export function prepareDeconstruct(
  snapshot: GraphSnapshot,
  payload: DraftPayload,
  options: {
    retain?: Record<string, string>;
    sourceTitles?: Record<string, string>;
  } = {},
): PreparedCandidate {
  const hydration = hydrateDraft(cloneNodes(snapshot.nodes), snapshot.edges, payload, {
    nextNodeNumber: snapshot.nextNodeNumber,
    sourceTitles: options.sourceTitles,
    retain: options.retain,
  });
  const changes = diffNodes(snapshot.nodes, hydration.nodes, [
    "title",
    "actor",
    "unitLabel",
    "decisionOwner",
    "detail",
  ]);
  return {
    nodes: hydration.nodes,
    edges: hydration.edges,
    nextNodeNumber: hydration.nextNodeNumber,
    requestedUnits: snapshot.requestedUnits,
    changes,
    addedSteps: hydration.addedSteps,
    addedEvidence: hydration.addedEvidence,
    summary:
      `${hydration.addedSteps} new step(s), ${hydration.addedEvidence} sourced excerpt(s), ` +
      `${changes.length} field change(s)`,
  };
}

export type RewireEdit = {
  op: string;
  target_id: string;
  seconds?: number;
  title?: string;
  resource_id?: string | null;
  batch_size?: number;
  unit_cents?: number;
  actor?: string;
};

export type RewirePayload = {
  name: string;
  /** One of the six typed operators the edits perform. */
  operator?: OperatorId;
  /** The named parts of the change the handbook asks every operation to carry. */
  before?: string;
  after?: string;
  burden?: string;
  guard?: string;
  evidence_requirement?: string;
  rollback?: string;
  edits: RewireEdit[];
  assumption: string;
  new_burden: string;
  risk: string;
  falsifier: string;
};

export function prepareRewire(
  snapshot: GraphSnapshot,
  payload: RewirePayload,
): PreparedCandidate {
  const nodes = cloneNodes(snapshot.nodes);
  const edges = snapshot.edges.map((edge) => ({ ...edge }));
  const takenEdges = new Set(edges.map((edge) => edge.id));
  let nextNodeNumber = snapshot.nextNodeNumber;
  let addedSteps = 0;
  const update = (id: string, patch: Partial<CardData>) => {
    const node = nodes.find((candidate) => candidate.id === id);
    if (node) node.data = { ...node.data, ...patch };
  };
  for (const edit of payload.edits ?? []) {
    if (edit.op === "set_active_seconds") update(edit.target_id, { activeSeconds: edit.seconds ?? 0 });
    else if (edit.op === "set_batch_size") update(edit.target_id, { batchSize: edit.batch_size ?? 1 });
    else if (edit.op === "set_unit_cents") update(edit.target_id, { unitCents: edit.unit_cents ?? 0 });
    else if (edit.op === "set_actor") update(edit.target_id, { actor: edit.actor ?? "unknown" });
    else if (edit.op === "insert_step") {
      const target = nodes.find((candidate) => candidate.id === edit.target_id);
      if (!target) continue;
      const id = `review-${nextNodeNumber}`;
      nextNodeNumber += 1;
      const resourceId = edit.resource_id ?? target.data.resourceId ?? "operator";
      const outgoing = edges.find(
        (edge) => edge.relation === "flows_to" && edge.source === target.id,
      );
      const node: BoardNode = {
        id,
        type: "card",
        position: { x: target.position.x + 40, y: target.position.y + 170 },
        data: {
          family: "process",
          title: edit.title ?? "Review step",
          actor: target.data.actor ?? "Shop operator",
          tag: "Human Liability",
          artifactIn: target.data.artifactOut ?? "Work item",
          artifactOut: "Checked work",
          owner: target.data.owner ?? target.data.actor ?? "Shop operator",
          resourceId,
          batchSize: 1,
          activeSeconds: edit.seconds ?? 60,
          setupSeconds: 0,
          rateCentsPerHour: target.data.rateCentsPerHour ?? 4500,
          reworkBps: 0,
          unitCents: 0,
          repeatCents: 0,
          setupCents: 0,
        },
      };
      nodes.push(node);
      addedSteps += 1;
      const pool =
        nodes.find(
          (candidate) =>
            candidate.data.family === "constraint" &&
            (candidate.data.resourceId ?? candidate.id) === resourceId,
        ) ?? nodes.find((candidate) => candidate.data.family === "constraint");
      if (pool) {
        edges.push({
          id: uniqueEdge(takenEdges, `pool-${id}`),
          source: pool.id,
          target: id,
          relation: "uses_resource",
          ...RESOURCE,
        } as BoardEdge);
      }
      if (outgoing) {
        const index = edges.findIndex((edge) => edge.id === outgoing.id);
        if (index >= 0) edges.splice(index, 1);
        edges.push(
          {
            id: uniqueEdge(takenEdges, `wire-flows_to-${target.id}-${id}`),
            source: target.id,
            target: id,
            relation: "flows_to",
            ...FLOW,
          } as BoardEdge,
          {
            id: uniqueEdge(takenEdges, `wire-flows_to-${id}-${outgoing.target}`),
            source: id,
            target: outgoing.target,
            relation: "flows_to",
            ...FLOW,
          } as BoardEdge,
        );
      }
    }
  }
  const changes = diffNodes(snapshot.nodes, nodes, [
    "activeSeconds",
    "batchSize",
    "unitCents",
    "actor",
    "title",
  ]);
  return {
    nodes,
    edges,
    nextNodeNumber,
    requestedUnits: snapshot.requestedUnits,
    changes,
    addedSteps,
    addedEvidence: 0,
    summary: `${changes.length} field change(s), ${addedSteps} inserted step(s)`,
  };
}

export function prepareChallenge(
  snapshot: GraphSnapshot,
  payload: { target_id?: unknown; question?: unknown },
): PreparedCandidate {
  const nodes = cloneNodes(snapshot.nodes);
  const edges = snapshot.edges.map((edge) => ({ ...edge }));
  const targetId = typeof payload.target_id === "string" ? payload.target_id : "";
  const question = typeof payload.question === "string" ? payload.question : "";
  const target = nodes.find((candidate) => candidate.id === targetId);
  let nextNodeNumber = snapshot.nextNodeNumber;
  if (!target) {
    return {
      nodes,
      edges,
      nextNodeNumber,
      requestedUnits: snapshot.requestedUnits,
      changes: [],
      addedSteps: 0,
      addedEvidence: 0,
      summary: "the preview did not name a card on this branch",
    };
  }
  const id = `question-${nextNodeNumber}`;
  nextNodeNumber += 1;
  nodes.push({
    id,
    type: "card",
    position: { x: target.position.x + 40, y: target.position.y + 220 },
    data: { family: "action", title: "Open question", verb: "Challenge", detail: question },
  });
  edges.push({
    id: `target-${id}`,
    source: id,
    target: targetId,
    sourceHandle: "action_out",
    targetHandle: "action_in",
    relation: "targets",
  } as BoardEdge);
  return {
    nodes,
    edges,
    nextNodeNumber,
    requestedUnits: snapshot.requestedUnits,
    changes: diffNodes(snapshot.nodes, nodes, ["detail"]),
    addedSteps: 0,
    addedEvidence: 0,
    summary: `one open question attached to ${target.data.title}`,
  };
}

/** Patch values are typed; a gate list needs its ids and states, not "[object Object]". */
function describeValue(value: unknown): string {
  if (value === null || value === undefined) return "unknown";
  if (Array.isArray(value)) {
    const parts = value.map((entry) => {
      if (entry && typeof entry === "object") {
        const gate = entry as { id?: unknown; state?: unknown };
        return String(gate.id ?? "entry") + (gate.state ? ":" + String(gate.state) : "");
      }
      return String(entry);
    });
    return parts.length > 0 ? parts.join(", ") : "none";
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * One mechanism preview as a complete candidate graph. The workbench hands this
 * to the transactional fork; the live branch is never edited by a preset.
 */
export function prepareMechanism(
  snapshot: GraphSnapshot,
  preview: MechanismPreview,
): PreparedCandidate {
  const applied = applyPreview(snapshot.nodes, snapshot.edges, preview);
  const changes: CandidateChange[] = preview.patches.map((patch) => {
    const node = snapshot.nodes.find((candidate) => candidate.id === patch.nodeId);
    return {
      nodeId: patch.nodeId,
      title: node?.data.title ?? patch.nodeId,
      field: patch.field,
      before: describeValue(patch.before),
      after: describeValue(patch.after),
    };
  });
  for (const node of preview.addNodes) {
    changes.push({
      nodeId: node.id,
      title: node.data.title,
      field: "card",
      before: "absent",
      after: "added",
    });
  }
  return {
    nodes: applied.nodes,
    edges: applied.edges,
    nextNodeNumber: snapshot.nextNodeNumber,
    requestedUnits: snapshot.requestedUnits,
    changes,
    addedSteps: preview.addNodes.filter((node) => node.data.family === "process").length,
    addedEvidence: preview.addNodes.filter((node) => node.data.family === "evidence").length,
    summary:
      preview.patches.length +
      " field change(s), " +
      preview.addNodes.length +
      " added card(s), " +
      preview.removeEdges.length +
      " rewired edge(s)",
  };
}

export type { DraftCitation, DraftPayload };
