/**
 * The one reducer that turns committed events into notebook state.
 *
 * Rules the plan fixes, enforced here and tested in `tests/unit/reducer.test.ts`:
 *  - an event at or below the cursor is dropped;
 *  - an event at cursor + 1 applies every change and advances the cursor in one
 *    step;
 *  - a gap or an explicit snapshot request stops application until a fresh
 *    snapshot repairs continuity;
 *  - semantic state (nodes, edges, proposals) never carries viewport data —
 *    layout rows are separate, device-scoped presentation.
 */
import type {
  BranchState,
  Edge,
  Event as NotebookEvent,
  Node,
  Proposal,
  Run,
  Snapshot,
} from "../api/generated";

export type LayoutRow = {
  view_id: string;
  device_id: string;
  node_id: string;
  revision: number;
  x: number;
  y: number;
  pinned: boolean;
};

export type BranchModel = {
  branch_id: string;
  name: string;
  parent_branch_id: string | null;
  base_seq: number | null;
  nodes: Record<string, Node>;
  edges: Record<string, Edge>;
  proposals: Record<string, Proposal>;
  layouts: Record<string, LayoutRow>;
};

export type NotebookModel = {
  notebook_id: string;
  title: string;
  seq: number;
  branches: Record<string, BranchModel>;
  runs: Record<string, Run>;
  /** Set when a gap or refresh request means the model is not trustworthy. */
  stale: boolean;
  staleReason?: string;
};

export type ApplyResult =
  | { status: "applied"; model: NotebookModel }
  | { status: "duplicate"; model: NotebookModel }
  | { status: "gap"; model: NotebookModel }
  | { status: "refresh"; model: NotebookModel };

function emptyBranch(state: BranchState): BranchModel {
  const layouts: Record<string, LayoutRow> = {};
  for (const row of state.layouts) layouts[layoutKey(row.node_id, row.view_id, row.device_id)] = row;
  return {
    branch_id: state.branch.branch_id,
    name: state.branch.name,
    parent_branch_id: state.branch.parent_branch_id,
    base_seq: state.branch.base_seq,
    nodes: Object.fromEntries(state.nodes.map((n) => [n.node_id, n])),
    edges: Object.fromEntries(state.edges.map((e) => [e.edge_id, e])),
    proposals: Object.fromEntries(state.proposals.map((p) => [p.proposal_id, p])),
    layouts,
  };
}

export function layoutKey(nodeId: string, viewId: string, deviceId: string): string {
  return `${nodeId}|${viewId}|${deviceId}`;
}

export function modelFromSnapshot(snapshot: Snapshot): NotebookModel {
  return {
    notebook_id: snapshot.notebook_id,
    title: snapshot.title,
    seq: snapshot.seq,
    branches: Object.fromEntries(
      snapshot.branches.map((b) => [b.branch.branch_id, emptyBranch(b)]),
    ),
    runs: Object.fromEntries(snapshot.runs.map((r) => [r.run_id, r])),
    stale: false,
  };
}

export function applyEvent(model: NotebookModel, event: NotebookEvent): ApplyResult {
  if (event.seq <= model.seq) return { status: "duplicate", model };
  if (event.seq !== model.seq + 1) {
    return {
      status: "gap",
      model: { ...model, stale: true, staleReason: `expected seq ${model.seq + 1}, saw ${event.seq}` },
    };
  }
  if (model.stale) {
    return { status: "gap", model };
  }
  const branchId = event.branch_id;
  const branch = model.branches[branchId];
  const next: NotebookModel = {
    ...model,
    seq: event.seq,
    branches: { ...model.branches },
    runs: { ...model.runs },
  };
  const target: BranchModel = branch
    ? { ...branch, nodes: { ...branch.nodes }, edges: { ...branch.edges },
        proposals: { ...branch.proposals }, layouts: { ...branch.layouts } }
    : { branch_id: branchId, name: "branch", parent_branch_id: null, base_seq: null,
        nodes: {}, edges: {}, proposals: {}, layouts: {} };

  for (const change of event.changes) {
    switch (change.kind) {
      case "node_upsert":
        target.nodes[change.value.node_id] = change.value;
        break;
      case "edge_upsert":
        target.edges[change.value.edge_id] = change.value;
        break;
      case "proposal_upsert":
        target.proposals[change.value.proposal_id] = change.value;
        break;
      case "layout_upsert": {
        const row = change.value;
        target.layouts[layoutKey(row.node_id, row.view_id, row.device_id)] = row;
        break;
      }
      case "run_upsert":
        next.runs[change.value.run_id] = change.value;
        break;
      case "remove_object":
        if (change.object_type === "node") delete target.nodes[change.object_id];
        else if (change.object_type === "edge") delete target.edges[change.object_id];
        else delete target.proposals[change.object_id];
        break;
      case "remove_layout":
        delete target.layouts[layoutKey(change.node_id, change.view_id, change.device_id)];
        break;
      case "refresh_snapshot":
        return {
          status: "refresh",
          model: {
            ...next,
            stale: true,
            staleReason: `snapshot refresh required (${change.reason})`,
          },
        };
    }
  }
  next.branches[branchId] = target;
  return { status: "applied", model: next };
}

/** Apply a batch, stopping at the first refusal. */
export function applyEvents(
  model: NotebookModel,
  events: NotebookEvent[],
): { model: NotebookModel; applied: number; stop?: ApplyResult["status"] } {
  let current = model;
  let applied = 0;
  for (const event of events) {
    const result = applyEvent(current, event);
    if (result.status === "applied") {
      current = result.model;
      applied += 1;
      continue;
    }
    if (result.status === "duplicate") continue;
    return { model: result.model, applied, stop: result.status };
  }
  return { model: current, applied };
}

// -- selectors used by every view (outline, canvas, phone reader) -----------

export function childrenOf(branch: BranchModel, parentId: string | null): Node[] {
  return Object.values(branch.nodes)
    .filter((n) => (n.parent_id ?? null) === parentId)
    .sort((a, b) => (a.outline_order ?? 0) - (b.outline_order ?? 0) || a.node_id.localeCompare(b.node_id));
}

export function edgesFor(branch: BranchModel, nodeId: string): Edge[] {
  return Object.values(branch.edges)
    .filter((e) => e.from_node_id === nodeId || e.to_node_id === nodeId)
    .sort((a, b) => a.edge_id.localeCompare(b.edge_id));
}

export function neighbours(branch: BranchModel, nodeId: string): Node[] {
  const ids = new Set<string>();
  for (const edge of edgesFor(branch, nodeId)) {
    ids.add(edge.from_node_id === nodeId ? edge.to_node_id : edge.from_node_id);
  }
  return [...ids].map((id) => branch.nodes[id]).filter((n): n is Node => Boolean(n));
}

export function openProposals(branch: BranchModel, nodeId?: string): Proposal[] {
  return Object.values(branch.proposals)
    .filter((p) => p.status === "open" && (!nodeId || p.node_id === nodeId))
    .sort((a, b) => a.proposal_id.localeCompare(b.proposal_id));
}

export type OutlineRow = { node: Node; depth: number };

/** Depth-first, parent-ordered flattening; containment cycles cannot exist. */
export function outlineRows(branch: BranchModel): OutlineRow[] {
  const rows: OutlineRow[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const node of childrenOf(branch, parentId)) {
      rows.push({ node, depth });
      walk(node.node_id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

export function ancestors(branch: BranchModel, nodeId: string): Node[] {
  const path: Node[] = [];
  let current = branch.nodes[nodeId];
  while (current?.parent_id) {
    const parent = branch.nodes[current.parent_id];
    if (!parent) break;
    path.unshift(parent);
    current = parent;
  }
  return path;
}
