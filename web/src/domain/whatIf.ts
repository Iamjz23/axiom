import { editInline } from "./inlineControl";
import { hashText } from "./semantic";
import { toGraphPayload } from "./snapshot";
import { editQuickBar, reviseConfidence, type StudioMeta } from "./studio";
import type { BoardEdge, BoardNode } from "./types";

export type LayerGraph = {
  nodes: BoardNode[]; edges: BoardEdge[]; requestedUnits: number; nextNodeNumber: number;
  studioMeta: StudioMeta | null;
};

type Identity = { blueprintId: string; branchId: string; rev: number; graphVersion: 1 | 2 | 3 | 4 };
export type WhatIf = Identity & {
  status: "preview" | "saving" | "error";
  modifiedNodeIds: string[];
  error: string | null;
  /** The bounded, same-tab recovery record could be saved. */
  recoverable: boolean;
  original: LayerGraph;
  fingerprint: string;
  childId: string;
  submittedName: string | null;
};

export function captureLayer(board: LayerGraph): LayerGraph {
  const { nodes, edges, requestedUnits, nextNodeNumber, studioMeta } = board;
  return { nodes, edges, requestedUnits, nextNodeNumber, studioMeta };
}

function fingerprint(graph: LayerGraph, version: Identity["graphVersion"]) {
  // Includes node and case order. Only the digest, not those identifiers, is cached.
  return hashText(JSON.stringify(toGraphPayload(graph.nodes, graph.edges, version)));
}

export function beginLayer(identity: Identity, original: LayerGraph): WhatIf {
  return {
    ...identity, original, fingerprint: fingerprint(original, identity.graphVersion),
    status: "preview", error: null, recoverable: false, modifiedNodeIds: [],
    childId: "br_" + crypto.randomUUID().replace(/-/g, "").slice(0, 12), submittedName: null,
  };
}

type Change = [index: number, channel: "slider" | "price", value: number | null];

function changes(original: BoardNode[], next: BoardNode[]): Change[] {
  if (original.length !== next.length) throw new Error("The board changed during the preview.");
  const edits: Change[] = [];
  for (const [i, node] of original.entries()) {
    if (node.id !== next[i].id) throw new Error("The board changed during the preview.");
    const a = node.data, b = next[i].data;
    if (a === b) continue;
    const key = a.family === "demand" ? "requestedUnits" : a.family === "process" ? "activeSeconds"
      : a.family === "constraint" ? "availableSeconds" : a.family === "decision" ? "exceptionCases" : null;
    if (key && b[key] !== a[key]) edits.push([i, "slider", b[key] ?? null]);
    if (a.family === "demand" && (a.unitPriceCents ?? null) !== (b.unitPriceCents ?? null)) {
      edits.push([i, "price", b.unitPriceCents ?? null]);
    }
  }
  return edits;
}

const keyFor = (identity: Identity) => "axiom:what-if:v1:" + identity.blueprintId + ":" + identity.branchId;

export function clearLayer(identity: Identity) {
  try { sessionStorage.removeItem(keyFor(identity)); } catch { /* tab storage is optional */ }
}

/** No graph, observed rows, source IDs, excerpts, notes or old input values in browser storage. */
function remember(layer: WhatIf, edits: Change[]) {
  if (!edits.length) { clearLayer(layer); return true; }
  try {
    const { fingerprint, rev, childId, submittedName } = layer;
    sessionStorage.setItem(keyFor(layer), JSON.stringify({ fingerprint, rev, childId, submittedName, edits }));
    return true;
  } catch {
    clearLayer(layer);
    return false;
  }
}

function materialize(layer: WhatIf, edits: Change[], current: BoardNode[]) {
  const base = layer.original;
  const modified = new Set<string>();
  let nodes = base.nodes;
  // Always replay the small typed deltas against the captured baseline. Resetting
  // one field restores its original claim even while a different value is edited.
  for (const [index, channel, value] of edits) {
    const target = nodes[index];
    if (!Number.isSafeInteger(index) || !target) throw new Error("Unknown preview card.");
    if (channel === "price" && target.data.family === "demand") {
      nodes = editQuickBar(nodes, base.studioMeta, { priceCents: value });
    } else if (channel === "slider" && typeof value === "number") {
      nodes = editInline(nodes, base.edges, target.id, value);
    } else throw new Error("Invalid preview input.");
    modified.add(target.id);
  }
  const revised = base.studioMeta ? reviseConfidence(base.nodes, nodes, base.studioMeta) : { nodes, studioMeta: null };
  // Positions and measurements are view state, never part of a stored delta.
  const rendered = current.map((node, i) => {
    const data = revised.nodes[i].data;
    return node.data === data ? node : { ...node, data };
  });
  const demand = rendered.find((node) => node.data.family === "demand");
  return {
    nodes: rendered, requestedUnits: demand?.data.requestedUnits ?? base.requestedUnits,
    studioMeta: revised.studioMeta, saveState: "unsaved" as const, saveError: null,
    whatIf: { ...layer, modifiedNodeIds: [...modified], recoverable: remember(layer, edits) },
  };
}

export function previewLayer(layer: WhatIf, nodes: BoardNode[]) {
  return materialize(layer, changes(layer.original.nodes, nodes), nodes);
}

export function restoreLayer(identity: Identity, original: LayerGraph) {
  try {
    const text = sessionStorage.getItem(keyFor(identity));
    if (!text) return null;
    if (text.length > 32_768) throw new Error("Unsupported draft.");
    const saved = JSON.parse(text);
    if (saved.rev !== identity.rev || saved.fingerprint !== fingerprint(original, identity.graphVersion) ||
        typeof saved.childId !== "string" || !/^br_[a-f0-9]{12}$/.test(saved.childId) || !Array.isArray(saved.edits) ||
        !saved.edits.length || saved.edits.length > original.nodes.length + 1 ||
        !(saved.submittedName === null ||
          (typeof saved.submittedName === "string" && saved.submittedName.length > 0 && saved.submittedName.length <= 80))) {
      throw new Error("Stale preview.");
    }
    const seen = new Set<string>();
    for (const edit of saved.edits) {
      if (!Array.isArray(edit) || edit.length !== 3) throw new Error("Malformed preview.");
      const [index, field, value] = edit;
      const key = index + ":" + field;
      if (seen.has(key) || !Number.isSafeInteger(index) || !["slider", "price"].includes(field) ||
          !(Number.isSafeInteger(value) || (field === "price" && value === null))) {
        throw new Error("Ambiguous preview.");
      }
      seen.add(key);
    }
    const layer = beginLayer(identity, original);
    layer.childId = saved.childId;
    if (saved.submittedName) {
      layer.submittedName = saved.submittedName;
      layer.status = "error";
      layer.error = "A save was interrupted. Retry with the same variant ID or check the branch list.";
    }
    return materialize(layer, saved.edits, original.nodes);
  } catch {
    clearLayer(identity);
    return null;
  }
}
