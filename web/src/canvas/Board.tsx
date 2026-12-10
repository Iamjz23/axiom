import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  type EdgeTypes,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { CardNode } from "./Card";
import { InsertableEdge } from "./InsertableEdge";
import { InsertMenu, type InsertKind } from "./InsertMenu";
import { neighborIds } from "../domain/focus";
import { decisionReading, routedCountFor, type RouteArm } from "../domain/layers";
import { legalTargets, type LegalTarget } from "../domain/routeEdit";
import type { RoutedSummary } from "../domain/routedSummary";
import type { BoardEdge, BoardNode, ContextLabel } from "../domain/types";
import type { Relation } from "../domain/types";
import { useBlueprint } from "../state/blueprint";
import { useWorkspace } from "../state/workspace";

/** A wire is a thin target; this is the width of the invisible hit area around it. */
const EDGE_INTERACTION_WIDTH = 28;

const nodeTypes = { card: CardNode } satisfies NodeTypes;
const edgeTypes = { insertable: InsertableEdge } satisfies EdgeTypes;

/**
 * W5b: each annotation gets its own pattern as well as its own words, so
 * decision rights and material are distinguishable without colour.
 */
const CONTEXT_DASH: Record<ContextLabel, string> = {
  money: "9 3",
  information: "2 4",
  material: "12 2 2 2",
  decision: "6 3 2 3",
};

const EDGE_LOOK: Record<Relation, { stroke: string; dash?: string; label?: string }> = {
  flows_to: { stroke: "#454a45" },
  uses_resource: { stroke: "#6f8468", dash: "4 4", label: "minutes" },
  attaches_evidence: { stroke: "#a8862f", dash: "2 5", label: "claim" },
  targets: { stroke: "#6d5b8c", dash: "7 4" },
  context: { stroke: "#8a6f4d", dash: "1 4" },
};

function styledEdges(
  edges: BoardEdge[],
  nodes: BoardNode[],
  selectedEdgeId: string | null,
  layer: "work" | "decision" | "money",
  routedSummary: RoutedSummary | null,
  selectedDecisionLine: string | null,
  onInsert: (edgeId: string) => void,
  onOpenCases: (edgeId: string, arm: RouteArm) => void,
): BoardEdge[] {
  const titleOf = (id: string): string => {
    const node = nodes.find((candidate) => candidate.id === id);
    return node?.data.title?.trim() ? node.data.title : id;
  };
  return edges.map((edge) => {
    const look = EDGE_LOOK[edge.relation] ?? EDGE_LOOK.flows_to;
    const context = edge.relation === "context" ? edge.contextLabel ?? "information" : null;
    const kind = context ? `annotation: ${context}` : look.label ?? "volume";
    const label = edge.relation === "flows_to" ? "" : kind;
    const source = nodes.find((node) => node.id === edge.source);
    const sourceIsSplit = source?.data.family === "decision";
    const arm =
      sourceIsSplit && edge.sourceHandle === "standard_out"
        ? "standard"
        : sourceIsSplit && edge.sourceHandle === "exception_out"
          ? "exception"
          : null;
    const routed = layer === "work" && arm ? routedCountFor(edge, nodes, routedSummary) : null;
    const decision =
      layer === "decision" && edge.id === selectedEdgeId ? selectedDecisionLine : null;
    const className = [
      context ? `edge-annotation edge-annotation--${context}` : "",
      `edge-layer--${layer}`,
    ]
      .filter(Boolean)
      .join(" ");
    return {
      ...edge,
      type: "insertable",
      selected: edge.id === selectedEdgeId,
      interactionWidth: EDGE_INTERACTION_WIDTH,
      // Screen readers get the ends and the relation, not two raw ids.
      ariaLabel: `${titleOf(edge.source)} to ${titleOf(edge.target)} (${kind})`,
      className,
      data: {
        label,
        decision,
        layer,
        arm,
        count: routed?.count ?? null,
        insertable: edge.relation === "flows_to",
        onInsert,
        onOpenCases,
      },
      style: {
        stroke: look.stroke,
        strokeWidth: edge.id === selectedEdgeId ? 3 : 1.6,
        strokeDasharray: context ? CONTEXT_DASH[context] : look.dash,
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: look.stroke,
        width: 16,
        height: 16,
      },
    };
  });
}

/**
 * W5a/W5b: the board owns the small overlays that are not graph state — the
 * insertion menu, the pending connection (from the workspace store), and the
 * case set behind a routed arm count. None of them is saved.
 */
export function Board({ routedSummary = null }: { routedSummary?: RoutedSummary | null }) {
  const nodes = useBlueprint((state) => state.nodes);
  const edges = useBlueprint((state) => state.edges);
  const onNodesChange = useBlueprint((state) => state.onNodesChange);
  const onEdgesChange = useBlueprint((state) => state.onEdgesChange);
  const onConnect = useBlueprint((state) => state.connectFromConnection);
  const select = useBlueprint((state) => state.select);
  const selectEdge = useBlueprint((state) => state.selectEdge);
  const previewInsert = useBlueprint((state) => state.previewInsert);
  const insertProcess = useBlueprint((state) => state.insertProcess);
  const insertSplit = useBlueprint((state) => state.insertSplit);
  const connectPins = useBlueprint((state) => state.connectPins);
  const layer = useWorkspace((state) => state.layer);
  const selectedEdgeId = useWorkspace((state) => state.selectedEdgeId);
  const pending = useWorkspace((state) => state.pendingConnection);
  const clearPending = useWorkspace((state) => state.clearPendingConnection);
  const announce = useWorkspace((state) => state.setPendingAnnouncement);
  const selectedId = useBlueprint((state) => state.selectedId);
  const focusMode = useBlueprint((state) => state.focusMode);

  const [insertEdgeId, setInsertEdgeId] = useState<string | null>(null);
  const [insertKind, setInsertKind] = useState<InsertKind | null>(null);
  const [caseArm, setCaseArm] = useState<{ edgeId: string; arm: RouteArm } | null>(null);

  const onInsert = useCallback((edgeId: string) => {
    setInsertEdgeId(edgeId);
    // The preview opens on the safer insertion; split remains an explicit choice.
    setInsertKind("process");
    setCaseArm(null);
  }, []);
  const onOpenCases = useCallback((edgeId: string, arm: RouteArm) => {
    setCaseArm({ edgeId, arm });
  }, []);

  const selectedDecisionLine = useMemo(() => {
    if (layer !== "decision" || !selectedEdgeId) return null;
    const edge = edges.find((candidate) => candidate.id === selectedEdgeId);
    return edge ? decisionReading(edge, nodes, edges).line : null;
  }, [layer, selectedEdgeId, nodes, edges]);

  const drawnEdges = useMemo(
    () =>
      styledEdges(
        edges,
        nodes,
        selectedEdgeId,
        layer,
        routedSummary,
        selectedDecisionLine,
        onInsert,
        onOpenCases,
      ),
    [
      edges,
      nodes,
      selectedEdgeId,
      layer,
      routedSummary,
      selectedDecisionLine,
      onInsert,
      onOpenCases,
    ],
  );
  const visible = useMemo(
    () => (focusMode ? neighborIds(edges, selectedId) : null),
    [focusMode, edges, selectedId],
  );
  const drawnNodes = useMemo(
    () =>
      nodes.map((node) => {
        const dimmed = visible !== null && !visible.has(node.id);
        return {
          ...node,
          selected: node.id === selectedId,
          className: dimmed ? "is-dimmed" : undefined,
          style: { ...node.style, opacity: dimmed ? 0.22 : 1 },
        };
      }),
    [nodes, selectedId, visible],
  );

  const insertEdge = insertEdgeId
    ? edges.find((candidate) => candidate.id === insertEdgeId) ?? null
    : null;
  const preview = useMemo(
    () => (insertEdgeId && insertKind ? previewInsert(insertEdgeId, insertKind) : null),
    [insertEdgeId, insertKind, previewInsert, nodes, edges],
  );
  const splitReason = useMemo(() => {
    if (!insertEdge) return "That wire is no longer on the board.";
    if (insertEdge.relation !== "flows_to") return "Only a volume wire can take a split.";
    return previewInsert(insertEdge.id, "split").error;
  }, [insertEdge, previewInsert, nodes, edges]);

  const legal = useMemo(
    () =>
      pending
        ? legalTargets({ nodes, edges }, { nodeId: pending.nodeId, handle: pending.handle })
        : [],
    [pending, nodes, edges],
  );

  const completeFromMenu = (target: LegalTarget) => {
    if (!pending) return;
    connectPins(pending, {
      nodeId: target.nodeId,
      handle: target.handle,
      title: target.title,
      direction: target.direction === "to" ? "in" : "out",
    });
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (insertEdgeId) {
        event.preventDefault();
        setInsertEdgeId(null);
        setInsertKind(null);
        return;
      }
      if (pending) {
        event.preventDefault();
        clearPending();
        announce("Connection cancelled. Nothing was saved.");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [insertEdgeId, pending, clearPending, announce]);

  const caseSet = useMemo(() => {
    if (!caseArm) return null;
    const edge = edges.find((candidate) => candidate.id === caseArm.edgeId);
    const economics = nodes.find((node) => node.data.family === "economics");
    const rows = (economics?.data.exceptionRegister ?? []).filter(
      (row) => row.path === caseArm.arm,
    );
    const count = edge ? routedCountFor(edge, nodes, routedSummary)?.count ?? null : null;
    return { ...caseArm, edge, rows, count };
  }, [caseArm, edges, nodes, routedSummary]);

  return (
    <div className="board" id="board" tabIndex={-1} aria-label="Blueprint canvas">
      <ReactFlow
        nodes={drawnNodes}
        edges={drawnEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={(_event, node) => select(node.id)}
        onEdgeClick={(_event, edge) => selectEdge(edge.id)}
        onPaneClick={() => select(null)}
        onConnect={onConnect}
        nodesConnectable
        deleteKeyCode={null}
        zoomOnScroll={false}
        preventScrolling={false}
        connectOnClick={false}
        onInit={(instance) => {
          // React Flow measures node boxes after the first paint; fit once more
          // so the widest card is not clipped under the inspector.
          window.requestAnimationFrame(() => instance.fitView({ padding: 0.18 }));
        }}
        connectionLineStyle={{ stroke: "#454a45", strokeWidth: 1.6 }}
        fitView
        fitViewOptions={{ padding: 0.18 }}
        minZoom={0.3}
        maxZoom={1.6}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={22} size={1} color="#d8d2c4" />
        <Controls showInteractive={false} />
      </ReactFlow>

      {pending ? (
        <section
          className="pending-connection"
          id="pending-connection"
          aria-label="Pending connection"
          aria-live="polite"
        >
          <p>
            Connecting from <strong>{pending.title}</strong> ({pending.handle}). Choose a legal
            target, or press Escape to cancel.
          </p>
          <div className="pending-connection__targets" id="pin-legal-targets">
            {legal.length > 0 ? (
              legal.map((target) => (
                <button
                  key={`${target.nodeId}-${target.handle}`}
                  id={`legal-target-${target.nodeId}`}
                  type="button"
                  className="button button--quiet"
                  data-target-id={target.nodeId}
                  data-target-handle={target.handle}
                  onClick={() => completeFromMenu(target)}
                >
                  {target.title}
                  <span className="small muted"> {target.direction === "to" ? "→" : "←"} {target.handle}</span>
                </button>
              ))
            ) : (
              <p className="small muted" id="pin-no-targets">
                No card can take this pin right now. Remove a blocking wire, or choose another pin.
              </p>
            )}
          </div>
          <button
            id="pending-connection-cancel"
            type="button"
            className="button button--quiet"
            onClick={() => {
              clearPending();
              announce("Connection cancelled. Nothing was saved.");
            }}
          >
            Cancel
          </button>
        </section>
      ) : null}

      {insertEdge ? (
        <InsertMenu
          edge={insertEdge}
          kind={insertKind}
          plan={preview?.plan ?? null}
          error={preview?.error ?? null}
          splitReason={splitReason}
          onChoose={(kind) => setInsertKind(kind)}
          onApply={() => {
            if (insertKind === "process") insertProcess(insertEdge.id);
            else if (insertKind === "split") insertSplit(insertEdge.id);
            setInsertEdgeId(null);
            setInsertKind(null);
          }}
          onCancel={() => {
            setInsertEdgeId(null);
            setInsertKind(null);
          }}
        />
      ) : null}

      {caseSet ? (
        <aside
          className="route-case-set"
          id="route-case-set"
          role="region"
          aria-label={`${caseSet.arm} arm case set`}
        >
          <header>
            <h3>
              {caseSet.arm} arm · {caseSet.count ?? "unknown"} {caseSet.count === 1 ? "case" : "cases"}
            </h3>
            <button
              id="route-case-close"
              type="button"
              className="button button--quiet"
              onClick={() => setCaseArm(null)}
            >
              Close
            </button>
          </header>
          {caseSet.rows.length > 0 ? (
            <ul id="route-case-rows">
              {caseSet.rows.map((row) => (
                <li key={row.id} data-case={row.caseKey} data-outcome={row.outcome}>
                  <strong>{row.caseKey}</strong> · {row.outcome}
                  {row.duplicateCandidate ? " · duplicate candidate" : ""}
                  {row.note ? <span className="small muted"> · {row.note}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="small muted">
              The exception register has no case on this arm; the aggregate still comes from the
              routed result.
            </p>
          )}
          <p id="route-authorized" className="small">
            {routedSummary
              ? `Authorized aggregate: ${routedSummary.completed} released, ${routedSummary.held} held, ${routedSummary.deferred} deferred · binding ${routedSummary.bottleneck}.`
              : "No routed aggregate is computed for this board."}
          </p>
        </aside>
      ) : null}
    </div>
  );
}
