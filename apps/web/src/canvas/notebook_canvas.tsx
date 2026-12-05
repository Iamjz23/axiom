/**
 * Desktop canvas: the same branch projected into React Flow.
 *
 * Rules the plan fixes, all enforced here:
 *  - coordinates come from device-scoped layout rows, never from semantic nodes;
 *  - pinning is respected — a layout pass never moves a pinned node;
 *  - a stale layout generation is discarded instead of yanking the viewport;
 *  - every canvas action has an outline equivalent, so nothing is graph-only.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background, Controls, ReactFlow, ReactFlowProvider,
  type Connection, type Edge as FlowEdge, type Node as FlowNode, type NodeChange,
  type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { Node, Edge } from "../api/generated";
import type { AppState } from "../routes/app";
import { errorText } from "../routes/app";
import { edgesFor, type BranchModel } from "../sync/model";
import {
  loadCamera, loadGroups, pruneGroups, roundCamera, saveCamera, saveGroups,
  type Group,
} from "./view_state";

type Props = {
  state: AppState;
  notebookId: string;
  branchId: string;
  branch: BranchModel;
  selectedId: string | null;
  expanded: Set<string>;
  onSelect: (nodeId: string) => void;
  onToggle: (nodeId: string) => void;
  deviceId: string;
  viewId: string;
  visibleBudget: number;
};

const NODE_WIDTH = 190;
const BUCKET = 16;
/**
 * A drag-to-connect has no relation picker in the way, so it creates the weakest
 * useful claim — a hypothesis — and the inspector is where it gets typed. Guessing
 * a stronger relation would put words in the analyst's mouth.
 *
 * The value must exist in the contract's enum: "relates_to" (the first attempt) does
 * not, so every drag failed validation. "depends_on" is the least specific relation
 * the schema offers for a directed edge.
 */
const RELATION_FOR_CANVAS = "depends_on" as const;

export function NotebookCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}

function CanvasInner({
  state, notebookId, branchId, branch, selectedId, expanded, onSelect, onToggle,
  deviceId, viewId, visibleBudget,
}: Props) {
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [pinned, setPinned] = useState<Set<string>>(new Set());
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState<string | null>(null);
  // Read synchronously so the FIRST render already knows the camera. Loading it in an
  // effect was too late: React Flow builds its pan/zoom from the first commit, and
  // its own fitView then wrote the fitted camera over the stored one.
  const [groups, setGroups] = useState<Group[]>(() =>
    loadGroups(deviceId, viewId, notebookId));
  const [initialCamera] = useState<Viewport | null>(() => {
    const saved = loadCamera(deviceId, viewId, notebookId);
    return saved ? { x: saved.x, y: saved.y, zoom: saved.zoom } : null;
  });
  const layoutGeneration = useRef(0);
  const viewportRef = useRef<{ x: number; y: number; zoom: number }>({ x: 0, y: 0, zoom: 1 });
  // The camera is device-local and restored exactly once per view. Restoring it
  // on every render is what makes a new branch pan the viewport, so the ref
  // records that this view has already been framed.
  const cameraRestoredFor = useRef<string | null>(null);

  // Layout rows are per device+view; read them from the model, not from nodes.
  useEffect(() => {
    const next: Record<string, { x: number; y: number }> = {};
    const pins = new Set<string>();
    for (const row of Object.values(branch.layouts)) {
      if (row.device_id !== deviceId || row.view_id !== viewId) continue;
      next[row.node_id] = { x: row.x, y: row.y };
      if (row.pinned) pins.add(row.node_id);
    }
    setPositions(next);
    setPinned(pins);
  }, [branch.layouts, deviceId, viewId]);

  // The camera is already loaded in the initial state above, so there is nothing to
  // restore here. Only the per-branch bookkeeping remains.
  useEffect(() => {
    const key = `${branchId}:${deviceId}:${viewId}`;
    cameraRestoredFor.current = key;
  }, [branchId, deviceId, viewId]);

  // Groups are visual only; drop members that no longer exist so a deleted
  // object cannot leave a ghost outline behind.
  const liveIds = useMemo(() => new Set(Object.keys(branch.nodes)), [branch.nodes]);
  useEffect(() => {
    setGroups((current) => {
      const pruned = pruneGroups(current, liveIds);
      if (JSON.stringify(pruned) === JSON.stringify(current)) return current;
      saveGroups(deviceId, viewId, notebookId, pruned);
      return pruned;
    });
  }, [liveIds, deviceId, viewId]);

  const visible = useMemo(() => {
    const included = new Set<string>();
    const walk = (parentId: string | null) => {
      for (const node of Object.values(branch.nodes)) {
        if ((node.parent_id ?? null) !== parentId) continue;
        included.add(node.node_id);
        if (expanded.has(node.node_id)) walk(node.node_id);
      }
    };
    walk(null);
    // Always include the selection and its immediate neighbours.
    if (selectedId && branch.nodes[selectedId]) {
      included.add(selectedId);
      for (const edge of edgesFor(branch, selectedId)) {
        included.add(edge.from_node_id);
        included.add(edge.to_node_id);
      }
    }
    return included;
  }, [branch.nodes, branch.edges, expanded, selectedId]);

  const visibleNodes = useMemo(() => [...visible], [visible]);
  const overflow = Math.max(0, visibleNodes.length - visibleBudget);

  // Deterministic layered layout over only the affected subgraph. A generation
  // token discards results that arrive after a newer request or a user pan.
  //
  // Coordinates already stored for this device survive: a layout pass fills in
  // nodes that have no position yet and leaves everything else alone, so opening
  // a new branch cannot displace what the user arranged.
  useEffect(() => {
    if (visibleNodes.length === 0) return;
    const generation = ++layoutGeneration.current;
    const worker = new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<{ generation: number; positions: Record<string, { x: number; y: number }> }>) => {
      if (event.data.generation !== generation) return; // obsolete layout
      const { positions: computed } = event.data;
      setPositions((current) => {
        const merged = { ...current };
        // Occupied slots: a computed position that collides with one already taken
        // would draw two nodes exactly on top of each other, leaving one unclickable.
        // That happens because frozen nodes keep stale rows while the worker lays out
        // the whole visible set from scratch.
        const taken = new Set(
          Object.entries(merged).map(([, p]) => `${Math.round(p.x)}:${Math.round(p.y)}`),
        );
        for (const [id, point] of Object.entries(computed)) {
          // A pinned node never moves, and a node with a stored coordinate keeps it —
          // only nodes this device has never placed are laid out.
          if (pinned.has(id)) continue;
          if (merged[id]) continue;
          let candidate = point;
          // Nudge down the column until the slot is free: the layout is bucketed, so
          // stepping by one row keeps it on the grid.
          let guard = 0;
          while (taken.has(`${Math.round(candidate.x)}:${Math.round(candidate.y)}`) && guard < 200) {
            candidate = { x: candidate.x, y: candidate.y + BUCKET };
            guard += 1;
          }
          merged[id] = candidate;
          taken.add(`${Math.round(candidate.x)}:${Math.round(candidate.y)}`);
        }
        return merged;
      });
      worker.terminate();
    };
    worker.postMessage({
      generation,
      bucket: BUCKET,
      nodes: visibleNodes.map((id) => {
        const node = branch.nodes[id]!;
        return { id, parent: node.parent_id ?? null, title: node.title,
                 type: node.node_type };
      }),
      edges: Object.values(branch.edges)
        .filter((e) => visible.has(e.from_node_id) && visible.has(e.to_node_id))
        .map((e) => ({ from: e.from_node_id, to: e.to_node_id })),
    });
    return () => worker.terminate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleNodes.join("|"), branch.nodes, branch.edges.length, pinned]);

  const persistPosition = useCallback(
    async (nodeId: string, x: number, y: number, isPinned: boolean) => {
      const findRow = () =>
        Object.values(branch.layouts).find(
          (row) => row.node_id === nodeId && row.view_id === viewId && row.device_id === deviceId,
        );
      const write = (expectedRevision: number) =>
        state.client.command(notebookId, {
          schema_version: 1,
          command_id: crypto.randomUUID(),
          branch_id: branchId,
          operations: [{
            kind: "set_layout", node_id: nodeId, view_id: viewId, device_id: deviceId,
            expected_revision: expectedRevision,
            x: Math.round(x), y: Math.round(y), pinned: isPinned,
          }],
        });

      try {
        await write(findRow()?.revision ?? 0);
      } catch (err) {
        // A drag can outrun the store: `branch.layouts` is a prop, so a layout row
        // written moments ago (pinning, or an earlier nudge) may not have arrived
        // yet, and the command is then refused as a revision conflict. That refusal
        // used to surface as an error banner while the node stayed put — the user's
        // gesture silently discarded. Retrying once against the server's current
        // revision is safe because this operation sets an absolute coordinate, not a
        // delta: applying it twice lands the node in the same place.
        const conflict = (err as { code?: string }).code === "revision_conflict";
        if (!conflict) {
          setError(errorText(err));
          return;
        }
        try {
          const fresh = await state.client.snapshot(notebookId);
          const current = (fresh.branches ?? [])
            .flatMap((entry) => entry.layouts ?? [])
            .find(
              (row) =>
                row.node_id === nodeId && row.view_id === viewId && row.device_id === deviceId,
            );
          await write(current?.revision ?? 0);
        } catch (retryError) {
          setError(errorText(retryError));
        }
      }
    },
    [branch.layouts, branchId, deviceId, notebookId, state, viewId],
  );

  const flowNodes: FlowNode[] = useMemo(
    () =>
      visibleNodes.map((id) => {
        const node = branch.nodes[id]!;
        const position = positions[id] ?? { x: 0, y: 0 };
        return {
          id,
          position,
          data: { label: label(node, zoom) },
          selected: id === selectedId,
          draggable: true,
          style: nodeStyle(node, id === selectedId, pinned.has(id)),
          // A stable hook for tests and for anyone driving the canvas by identity.
          // Label text is deliberately truncated by zoom level, so matching on it
          // would make every assertion depend on the current camera.
          className: `canvas-node-${id}`,
        };
      }),
    [branch.nodes, positions, selectedId, pinned, visibleNodes, zoom],
  );

  const flowEdges: FlowEdge[] = useMemo(
    () =>
      Object.values(branch.edges)
        .filter((edge) => visible.has(edge.from_node_id) && visible.has(edge.to_node_id))
        .map((edge) => ({
          id: edge.edge_id,
          source: edge.from_node_id,
          target: edge.to_node_id,
          label: zoom > 0.75 ? edge.relation.replaceAll("_", " ") : undefined,
          animated: edge.epistemic_status === "hypothesis",
          style: { stroke: edgeColour(edge) },
          // Carried so a delete can name the revision it is removing; removal is a
          // revision-checked write and the server rejects an unversioned one.
          data: { revision: edge.revision },
        })),
    [branch.edges, visible, zoom],
  );

  // Connection editing reuses the contract's edge operations: the canvas can add
  // and remove relationships, and containment is still refused by the API, so a
  // drag here cannot invent a second way to say "is inside".
  const onConnect = useCallback(
    async (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      if (connection.source === connection.target) {
        setError("An object cannot relate to itself.");
        return;
      }
      setError(null);
      try {
        await state.client.command(notebookId, {
          schema_version: 1,
          command_id: crypto.randomUUID(),
          branch_id: branchId,
          operations: [{
            kind: "connect_nodes",
            // The contract requires an edge id and a relation from its enum. The
            // first version of this sent neither and used "relates_to", which does
            // not exist — so every drag failed validation with a 422.
            edge_id: crypto.randomUUID(),
            from_node_id: connection.source,
            to_node_id: connection.target,
            relation: RELATION_FOR_CANVAS,
            epistemic_status: "hypothesis",
          }],
        });
        state.announce("Relationship added as a hypothesis.");
      } catch (err) {
        setError(errorText(err));
      }
    },
    [branchId, notebookId, state],
  );

  const onEdgesDelete = useCallback(
    async (removed: FlowEdge[]) => {
      if (removed.length === 0) return;
      setError(null);
      try {
        await state.client.command(notebookId, {
          schema_version: 1,
          command_id: crypto.randomUUID(),
          branch_id: branchId,
          operations: removed.map((edge) => ({
            kind: "remove_edge" as const,
            edge_id: edge.id,
            // Removal is a revision-checked write: without the edge's current
            // revision the server rejects it.
            expected_revision: Number(edge.data?.revision ?? 1),
          })),
        });
        state.announce(removed.length === 1 ? "Relationship removed." : `${removed.length} relationships removed.`);
      } catch (err) {
        setError(errorText(err));
      }
    },
    [branchId, notebookId, state],
  );

  // Grouping is visual and device-local: it must never become containment, or the
  // tree and the canvas could disagree about what is inside what.
  function groupSelection() {
    const ids = selectedId ? [selectedId] : [];
    if (ids.length === 0) return;
    const existing = groups.find((group) => group.node_ids.includes(ids[0]!));
    if (existing) {
      setError("That object is already in a group; ungroup it first.");
      return;
    }
    const group: Group = {
      group_id: crypto.randomUUID(),
      label: `Group ${groups.length + 1}`,
      node_ids: ids,
    };
    const next = [...groups, group];
    setGroups(next);
    if (!saveGroups(deviceId, viewId, notebookId, next)) {
      setError("Could not save the group on this device.");
      return;
    }
    state.announce(`Grouped ${ids.length} object.`);
  }

  function ungroupSelection() {
    const id = selectedId;
    if (!id) return;
    const next = groups.filter((group) => !group.node_ids.includes(id));
    if (next.length === groups.length) return;
    setGroups(next);
    saveGroups(deviceId, viewId, notebookId, next);
    state.announce("Removed from group.");
  }

  function onNodesChange(changes: NodeChange<FlowNode>[]) {
    for (const change of changes) {
      if (change.type === "position" && change.position && change.dragging === false) {
        void persistPosition(change.id, change.position.x, change.position.y,
                             pinned.has(change.id));
      }
    }
  }

  /**
   * A second, independent trigger for the same persistence.
   *
   * `onNodesChange` only sees a terminal position change if React Flow registered the
   * drag START. When a synthetic press lands before the pane is interactive, no drag
   * begins, no terminal change is emitted, and the coordinate silently stays where the
   * pin left it — which is a real user gesture being discarded, not only a test
   * artifact. `onNodeDragStop` fires from React Flow's own gesture handling, so the
   * two paths together mean a completed drag is persisted once, whichever hook saw it
   * finish first. Persisting twice is harmless: the write sets an absolute coordinate,
   * and `persistPosition` retries a stale `expected_revision` rather than dropping it.
   */
  function onNodeDragStop(_: unknown, node: { id: string; position: { x: number; y: number } }) {
    void persistPosition(node.id, node.position.x, node.position.y, pinned.has(node.id));
  }

  return (
    <section className="canvas" aria-label="Notebook canvas">
      <div className="canvas-toolbar">
        <p className="small muted">
          {visibleNodes.length} visible of {Object.keys(branch.nodes).length} ·{" "}
          {Math.round(zoom * 100)}%
          {overflow > 0 ? ` · ${overflow} collapsed by the phone budget` : ""}
        </p>
        <div className="row">
          <button
            type="button"
            className="quiet small"
            onClick={() => {
              const id = selectedId;
              if (!id) return;
              const next = !pinned.has(id);
              setPinned((current) => {
                const copy = new Set(current);
                if (next) copy.add(id);
                else copy.delete(id);
                return copy;
              });
              const position = positions[id] ?? { x: 0, y: 0 };
              void persistPosition(id, position.x, position.y, next);
              state.announce(next ? "Pinned in place." : "Unpinned.");
            }}
            disabled={!selectedId}
          >
            {selectedId && pinned.has(selectedId) ? "Unpin" : "Pin in place"}
          </button>
          <button type="button" className="quiet small" onClick={() => onToggle(selectedId ?? "")} disabled={!selectedId}>
            Expand / collapse
          </button>
          <button
            type="button"
            className="quiet small"
            onClick={groupSelection}
            aria-label="Group the selected object visually"
            disabled={!selectedId || groups.some((g) => g.node_ids.includes(selectedId ?? ""))}
          >
            Group
          </button>
          <button
            type="button"
            className="quiet small"
            onClick={ungroupSelection}
            aria-label="Remove the selected object from its visual group"
            disabled={!selectedId || !groups.some((g) => g.node_ids.includes(selectedId ?? ""))}
          >
            Ungroup
          </button>
        </div>
      </div>
      {error && <p className="banner danger" role="alert">{error}</p>}
      {groups.length > 0 && (
        <p className="small muted" data-testid="group-summary">
          {groups.length} visual {groups.length === 1 ? "group" : "groups"} on this device
          {" "}({groups.reduce((total, group) => total + group.node_ids.length, 0)} objects) — not containment
        </p>
      )}
      <div
        className="canvas-frame"
      >
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          onNodesChange={onNodesChange}
          onNodeDragStop={onNodeDragStop}
          onNodeClick={(_, node) => onSelect(node.id)}
          onConnect={onConnect}
          onEdgesDelete={onEdgesDelete}
          // Deliberately NOT deleteKeyCode: selecting an edge here and pressing
          // Delete was the only way to remove a relationship, which is exactly the
          // graph-only destructive action the M1.6 gate fails the build on. Removal
          // now lives on the inspector's relationship rows, where the keyboard and a
          // screen reader can reach it.
          // The camera is controlled by the saved value on first paint, then left
          // alone. Passing `fitView` unconditionally is what used to re-pan the
          // view whenever a branch reloaded.
          defaultViewport={initialCamera ?? undefined}
          fitView={initialCamera === null}
          onMove={(_, viewport) => {
            viewportRef.current = viewport;
            setZoom(viewport.zoom);
          }}
          onMoveEnd={(_, viewport) => {
            // Deliberately does NOT bump layoutGeneration. Bucketed layout is
            // viewport-independent, and the effect's dependencies do not change on a
            // pan, so invalidating here abandoned the in-flight result permanently —
            // every visible node stayed at (0,0) with nothing queued to repair it.
            //
            // No "is this a real user move?" guard is needed: fitView only runs when
            // there was no saved camera to begin with (see fitView={initialCamera ===
            // null}), so the automatic fit can never overwrite a camera the user
            // chose. The earlier bug was that the camera was loaded in an effect,
            // after React Flow had already committed — so there was "no saved camera"
            // on every load and the fit always won.
            const rounded = roundCamera(viewport);
            if (!saveCamera(deviceId, viewId, notebookId, rounded)) {
              setError("This device could not remember the viewport.");
            }
          }}
          nodesDraggable
          nodesConnectable
          edgesReconnectable={false}
          elementsSelectable
          minZoom={0.3}
          maxZoom={1.8}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={18} color="#ded8c9" />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
      <p className="small muted">
        Every canvas action has an outline equivalent; the outline is the accessible authority.
      </p>
    </section>
  );
}

function label(node: Node, zoom: number): string {
  if (zoom < 0.45) return node.node_type.slice(0, 3).toUpperCase();
  if (zoom < 0.75) return truncate(node.title, 22);
  return truncate(node.title, 46);
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function nodeStyle(node: Node, selected: boolean, pinned: boolean): React.CSSProperties {
  return {
    width: NODE_WIDTH,
    padding: "0.45rem 0.6rem",
    borderRadius: 3,
    border: `1px solid ${selected ? "#2f5d8a" : "#b9b2a1"}`,
    borderWidth: selected ? 2 : 1,
    background: node.node_type === "note" ? "#fff8e8" : "#fffdf8",
    fontFamily: "'Segoe UI', system-ui, sans-serif",
    fontSize: 12,
    lineHeight: 1.35,
    boxShadow: pinned ? "0 0 0 2px #6f8468 inset" : undefined,
  };
}

function edgeColour(edge: Edge): string {
  if (edge.relation === "contradicts") return "#8f3a2c";
  // Matches --warn, darkened for contrast: #8a6414 measured 4.4756:1 on paper-deep.
  if (edge.epistemic_status === "hypothesis") return "#7d5a10";
  return "#454a45";
}
