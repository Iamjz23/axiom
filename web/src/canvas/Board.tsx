import {nextBand,type ZoomBand as Band} from "../domain/zoomBand";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { LiveContext, type LiveBoard } from "./liveBoard";
import "../styles/live-board.css";
import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  useStoreApi,
  type Viewport,
  useReactFlow,
  type EdgeTypes,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { CardNode } from "./Card";
import { ProposalNode, proposalGraph } from "./ProposalLane";
import { ReadOnlyCard } from "./ReadOnlyCard";
import { InsertableEdge } from "./InsertableEdge";
import { InsertMenu, type InsertKind } from "./InsertMenu";
import { neighborIds } from "../domain/focus";
import { decisionReading, routedCountFor, type RouteArm } from "../domain/layers";
import { legalTargets, type LegalTarget } from "../domain/routeEdit";
import type { DiffMark, GraphDiff } from "../domain/diff";
import type { RoutedSummary } from "../domain/routedSummary";
import type { BoardEdge, BoardNode, ContextLabel } from "../domain/types";
import type { Relation } from "../domain/types";
import { useBlueprint } from "../state/blueprint";
import { useWorkspace } from "../state/workspace";
import { sameRenderedWire, sameWireReaders } from "./drawIdentity";

/** A wire is a thin target; this is the width of the invisible hit area around it. */
const EDGE_INTERACTION_WIDTH = 28;

const nodeTypes = { card: CardNode, ghost: ReadOnlyCard, proposal: ProposalNode } satisfies NodeTypes;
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
  diffEdges: Map<string, "added" | "changed"> | null = null,
  live: LiveBoard | null = null,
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
    const diff = diffEdges?.get(edge.id) ?? null;
    const info = live?.edges.get(edge.id);
    const edgeState = info?.private ? "Private" : info?.load?.state;
    const cue = edgeState === "Private" ? "#e7bf57"
      : edgeState === "At capacity" || edgeState === "Blocked" ? "#ff667e"
      : edgeState === "Clear" ? "#4fc99f" : edgeState === "Warning" ? "#f7b95f" : undefined;
    const stroke = cue ?? (live && edge.relation === "flows_to" ? "#96a5bf" : look.stroke);
    const tools = live?.tools;
    const fault = !!tools?.path?.edgeIds.includes(edge.id);
    const flags = tools && !tools.reviewing ? tools.diagnosis.wires.get(edge.id) : undefined;
    const description = [info?.countLabel, info?.private ? "Private boundary" : undefined,
      fault ? "Fault path" : undefined, flags?.length ? "X-Ray: " + flags.join(", ") : undefined,
      info?.load ? info.load.name + " · " + info.load.load + " " + info.load.state : undefined].filter(Boolean).join(" · ");
    const className = [
      context ? `edge-annotation edge-annotation--${context}` : "",
      `edge-layer--${layer}`,
      diff ? `edge-diff--${diff}` : "",
      info?.private ? "edge-private" : "",
      info?.load ? "edge-loaded" : "",
      fault ? "edge-fault" : tools?.path && !info?.private ? "edge-unaffected" : "",
      flags?.length ? "edge-xray" : "",
      live?.trace?.edgeId === edge.id ? "edge-current" :
        live?.trace?.visitedEdgeIds.includes(edge.id) ? "edge-traced" : "",
    ]
      .filter(Boolean)
      .join(" ");
    return {
      ...edge,
      type: "insertable",
      selected: edge.id === selectedEdgeId,
      interactionWidth: EDGE_INTERACTION_WIDTH,
      // Screen readers get the ends and the relation, not two raw ids.
      ariaLabel: `${titleOf(edge.source)} to ${titleOf(edge.target)} (${kind})${diff ? ` — ${diff} by the trial` : ""}${description ? " · " + description : ""}`,
      className,
      data: {
        label: live && edge.relation === "uses_resource" ? "" : label,
        probing: tools?.reviewing,
        flagged: !!flags?.length,
        curved: !!live && (edge.relation === "flows_to" || (!live.routed && edge.relation === "uses_resource")),
        reading: live && description ? description : undefined,
        decision: live?.masked ? null : decision,
        layer,
        arm,
        description,
        private: info?.private,
        step: live?.trace?.edgeId === edge.id ? live.trace : null,
        count: live?.masked ? null : live ? (arm ? info?.count ?? null : null) : routed?.count ?? null,
        insertable: edge.relation === "flows_to" && !live?.sandbox,
        diff: diff ?? undefined,
        onInsert,
        onOpenCases,
      },
      style: {
        stroke,
        strokeWidth: (info?.width ?? 1.6) + (edge.id === selectedEdgeId ? 1.4 : 0),
        strokeDasharray: info?.private ? "2 6" : context ? CONTEXT_DASH[context] : look.dash,
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: fault && !info?.private ? "#ff667e" : stroke,
        width: live ? 18 / (info?.width ?? 1.6) : 16,
        height: live ? 18 / (info?.width ?? 1.6) : 16,
      },
    };
  });
}

/**
 * W5c.1: the read-only baseline beside the trial. The diff is computed by the
 * screen from the baseline branch and the branch on screen; the board only
 * renders it, so the overlay can never disagree with the panel's counts.
 */
export type BoardDiffOverlay = {
  baselineName: string;
  baseline: { nodes: BoardNode[]; edges: BoardEdge[] };
  diff: GraphDiff;
  /** The semantic digest the overlay describes; a stale overlay would differ. */
  generation: string;
  showRemoved: boolean;
  onToggleRemoved: () => void;
};

/**
 * W5a/W5b/W5c.1: the board owns the small overlays that are not graph state — the
 * insertion menu, the pending connection (from the workspace store), the case set
 * behind a routed arm count, and the trial's diff. None of them is saved.
 */
// Only band crossings trigger a render. Panning and continuous zoom do not
// subscribe the graph or each card to the viewport transform.
function BoardViewport({host,focus,identity,moves,refit}:{
  host:RefObject<HTMLDivElement|null>;focus?:string[];identity:string;
  moves:RefObject<number>;refit:RefObject<(()=>void)|null>;
}) {
  const store=useStoreApi();
  const {fitView,getViewport,setViewport}=useReactFlow();
  const view=useRef<{scope:string;before:Viewport;move:number}|null>(null);
  const band=useRef<Band|null>(null), width=useRef(0);
  const focusList=useRef(focus);
  focusList.current=focus;
  const focused=!!focus?.length;
  const focusStamp=JSON.stringify(focus??[]);
  useEffect(()=>{
    const root=host.current;
    if(!root) return;
    const update=(scale:number)=>{
      const next=nextBand(band.current,scale);
      if(!next || next===band.current) return;
      if(root.contains(document.activeElement) && document.activeElement?.closest("[data-live-input]")) return;
      band.current=next;
      root.dataset.zoom=next;
    };
    // The canvas itself never renders on transform updates; neither do cards.
    const pair=store.subscribe((s,p)=>{if(s.transform[2]!==p.transform[2]) update(s.transform[2]);});
    const settle=()=>queueMicrotask(()=>{if(root.isConnected) update(store.getState().transform[2]);});
    root.addEventListener("focusout",settle);
    update(store.getState().transform[2]);
    return ()=>{pair();root.removeEventListener("focusout",settle);};
  },[host,store]);
  useEffect(()=>{
    refit.current=()=>{
      const ids=focusList.current;
      void fitView(ids?.length?{nodes:ids.map(id=>({id})),maxZoom:1.12,padding:0.13}:{padding:0.13});
    };
    return ()=>{refit.current=null;};
  },[fitView,refit]);
  useEffect(()=>{
    if(view.current?.scope!==identity) view.current=null;
    if(!focused){
      const prior=view.current;
      view.current=null;
      if(prior && prior.move===moves.current) void setViewport(prior.before);
      return;
    }
    const move=moves.current;
    view.current ??={scope:identity,before:getViewport(),move};
    // A different option can add or remove a verification card. Fit its
    // structural bounds once, but never chase numeric values or a manual pan.
    if(view.current.move!==move) return;
    const frame=requestAnimationFrame(()=>{if(move===moves.current) refit.current?.();});
    return ()=>cancelAnimationFrame(frame);
  },[identity,focused,focusStamp,fitView,getViewport,setViewport,moves,refit]);
  useEffect(()=>{
    // Resize can fit an untouched base once, but a pan and a zoom are both
    // deliberate transforms even when the other coordinate stays unchanged.
    const measure=()=>{
      const w=host.current?.clientWidth??0;
      if(w===width.current) return;
      width.current=w;
      if(!focused && !moves.current) refit.current?.();
    };
    const root=host.current;
    if(!root) return;
    const observer=new ResizeObserver(measure);
    observer.observe(root);
    return ()=>observer.disconnect();
  },[host,moves,focused,refit]);
  return null;
}

type CachedCardDraw = { selected: boolean; dimmed: boolean; status: DiffMark["status"] | undefined; fields: string[] | undefined; draw: BoardNode };

export function Board({
  routedSummary = null,
  diffOverlay = null,
  readOnlyPlan,
}: {
  readOnlyPlan?: { nodes: BoardNode[]; edges: BoardEdge[] };
  routedSummary?: RoutedSummary | null;
  diffOverlay?: BoardDiffOverlay | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const blueprintId = useBlueprint(s => s.blueprintId);
  const branchId = useBlueprint(s => s.branchId);
  const identity = [blueprintId, branchId].join(":");
  const cameraMoves=useRef(0), refit=useRef<(()=>void)|null>(null);
  const navigate=()=>{cameraMoves.current++;};
  useEffect(()=>{cameraMoves.current=0;},[identity]);
  const live = useContext(LiveContext);
  // The preview topology is ephemeral; do not install it in the saved store.
  const nodes = useBlueprint((state) => readOnlyPlan?.nodes ?? state.nodes);
  const edges = useBlueprint((state) => readOnlyPlan?.edges ?? state.edges);
  const onNodesChange = useBlueprint((state) => state.onNodesChange);
  const onEdgesChange = useBlueprint((state) => state.onEdgesChange);
  const onConnect = useBlueprint((state) => state.connectFromConnection);
  const select = useBlueprint((state) => state.select);
  const selectEdge = useBlueprint((state) => state.selectEdge);
  const previewInsert = useBlueprint((state) => state.previewInsert);
  const insertProcess = useBlueprint((state) => state.insertProcess);
  const insertSplit = useBlueprint((state) => state.insertSplit);
  const connectPins = useBlueprint((state) => state.connectPins);
  const layer = useWorkspace((state) => readOnlyPlan ? "work" : state.layer);
  const selectedEdgeId = useWorkspace((state) => readOnlyPlan ? null : state.selectedEdgeId);
  const pending = useWorkspace((state) => readOnlyPlan ? null : state.pendingConnection);
  const clearPending = useWorkspace((state) => state.clearPendingConnection);
  const announce = useWorkspace((state) => state.setPendingAnnouncement);
  const selectedId = useBlueprint((state) => readOnlyPlan ? null : state.selectedId);
  const focusMode = useBlueprint((state) => state.focusMode);

  const [insertEdgeId, setInsertEdgeId] = useState<string | null>(null);
  const [insertKind, setInsertKind] = useState<InsertKind | null>(null);
  const caseArm = useWorkspace((state) => state.caseArm);
  const setCaseArm = useWorkspace((state) => state.setCaseArm);
  const reviewing = !!readOnlyPlan || !!live?.tools.reviewing;

  // Only this proven ordinary, editable trial has a reusable draw buffer.
  // No cache crosses projects, sibling trials, baseline replacements,
  // read-only review, live/proposal rendering or the removed-item toggle.
  // Ghost cards and removed wires are never added to these normal buffers.
  const baselineNodes = diffOverlay?.baseline.nodes;
  const baselineEdges = diffOverlay?.baseline.edges;
  const baselineName = diffOverlay?.baselineName;
  const showRemoved = diffOverlay?.showRemoved;
  const reuseScope = useMemo(
    () => blueprintId && branchId && !readOnlyPlan && !live && showRemoved !== undefined
      ? { blueprintId, branchId, baselineNodes, baselineEdges, baselineName } : null,
    [blueprintId, branchId, readOnlyPlan, live, showRemoved, baselineNodes, baselineEdges, baselineName],
  );
  const committed = useRef<{
    scope: NonNullable<typeof reuseScope>;
    nodes: BoardNode[];
    edgeInputs: readonly unknown[];
    normalEdges: BoardEdge[];
    wires: Map<BoardEdge, BoardEdge>;
    cards: Map<BoardNode, CachedCardDraw>;
  } | null>(null);

  useEffect(() => {
    if (!reviewing) return;
    setInsertEdgeId(null);
    setInsertKind(null);
    setCaseArm(null);
  }, [reviewing, setCaseArm]);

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

  // --- W5c.1: the trial's difference, read off the two boards -----------------
  const diffMarks = useMemo(() => {
    if (!diffOverlay) return null;
    return {
      added: new Set(diffOverlay.diff.nodes.added.map((ref) => ref.id)),
      changed: new Map(diffOverlay.diff.nodes.changed.map((change) => [change.id, change.fields])),
    };
  }, [diffOverlay]);

  const ghostNodes = useMemo(() => {
    if (!diffOverlay || !diffOverlay.showRemoved) return [] as BoardNode[];
    const baselineNodes = new Map(diffOverlay.baseline.nodes.map((node) => [node.id, node]));
    return diffOverlay.diff.nodes.removed.flatMap((ref) => {
      const node = baselineNodes.get(ref.id);
      if (!node) return [];
      // A node added without dimensions is rendered hidden until it is measured,
      // and a hidden node is never measured (React Flow 12). The baseline card's
      // compact face has a fixed size, so it is stated up front.
      const width = 190;
      const height = 96;
      const ghost = {
        ...node,
        type: "ghost",
        selected: false,
        draggable: false,
        selectable: false,
        connectable: false,
        focusable: false,
        className: "node-ghost",
        width,
        height,
        measured: { width, height },
        data: { ...node.data, __ghost: true },
        style: { ...node.style, width, height, opacity: 0.55 },
      };
      return [ghost as unknown as BoardNode];
    });
  }, [diffOverlay]);

  const diffEdges = useMemo(() => {
    if (!diffOverlay) return null;
    const marks = new Map<string, "added" | "changed">();
    for (const ref of diffOverlay.diff.edges.added) marks.set(ref.id, "added");
    for (const ref of diffOverlay.diff.edges.changed) marks.set(ref.id, "changed");
    return marks;
  }, [diffOverlay]);

  /**
   * A wire the trial removed has no candidate edge to style, so it is drawn from
   * the baseline as its own read-only line. It only appears when both of its ends
   * are on screen (a removed card has to be ghosted for its wires to reach it).
   */
  const removedEdges = useMemo((): BoardEdge[] => {
    if (!diffOverlay) return [];
    const baselineEdges = new Map(diffOverlay.baseline.edges.map((edge) => [edge.id, edge]));
    const present = new Set(nodes.map((node) => node.id));
    if (diffOverlay.showRemoved) {
      for (const ref of diffOverlay.diff.nodes.removed) present.add(ref.id);
    }
    return diffOverlay.diff.edges.removed.flatMap((ref) => {
      const edge = baselineEdges.get(ref.id);
      if (!edge || !present.has(edge.source) || !present.has(edge.target)) return [];
      return [
        {
          ...edge,
          id: `removed-${edge.id}`,
          type: "smoothstep",
          selectable: false,
          focusable: false,
          deletable: false,
          className: "edge-diff--removed",
          ariaLabel: `Removed wire: ${ref.text}`,
          data: { diff: "removed", label: "removed", layer },
          style: { stroke: "#9a4a3a", strokeDasharray: "3 5", strokeWidth: 1.2, opacity: 0.55 },
        } as BoardEdge,
      ];
    });
  }, [diffOverlay, nodes, layer]);

  const edgeInputs = useMemo(() =>
    [edges, selectedEdgeId, layer, routedSummary, selectedDecisionLine, onInsert, onOpenCases, diffEdges, live] as const,
    [edges, selectedEdgeId, layer, routedSummary, selectedDecisionLine, onInsert, onOpenCases, diffEdges, live],
  );
  const normalEdges = useMemo(() => {
    const prior = reuseScope && committed.current?.scope === reuseScope ? committed.current : null;
    // A geometry-only tick leaves all the exact wire readers unchanged.
    if (prior?.edgeInputs === edgeInputs && sameWireReaders(prior.nodes, nodes)) return prior.normalEdges;
    const fresh = styledEdges(edges, nodes, selectedEdgeId, layer, routedSummary,
      selectedDecisionLine, onInsert, onOpenCases, diffEdges, live);
    if (!prior) return fresh;
    return fresh.map((edge, i) => {
      const old = prior.wires.get(edges[i]);
      return old && sameRenderedWire(old, edge) ? old : edge;
    });
  }, [nodes, edgeInputs, reuseScope]);
  const drawnEdges = useMemo(() =>
    removedEdges.length ? [...normalEdges, ...removedEdges] : normalEdges,
    [normalEdges, removedEdges],
  );
  const visible = useMemo(
    () => (focusMode ? neighborIds(edges, selectedId) : null),
    [focusMode, edges, selectedId],
  );
  const nodeProjection = useMemo(() => {
    const prior = reuseScope && committed.current?.scope === reuseScope ? committed.current : null;
    const cards = reuseScope ? new Map<BoardNode, CachedCardDraw>() : null;
    const drawn = nodes.map((node) => {
      const selected = node.id === selectedId;
      const dimmed = visible !== null && !visible.has(node.id);
      const status = diffMarks?.added.has(node.id) ? "added"
        : diffMarks?.changed.has(node.id) ? "changed" : undefined;
      const fields = status === "changed" ? diffMarks?.changed.get(node.id) : undefined;
      const old = prior?.cards.get(node);
      if (old && old.selected === selected && old.dimmed === dimmed &&
          old.status === status && old.fields === fields) {
        cards?.set(node, old);
        return old.draw;
      }
      const mark: DiffMark | undefined = status === "changed" ? { status, fields }
        : status ? { status } : undefined;
      const draw: BoardNode = {
        ...node,
        selected,
        className: [
          dimmed ? "is-dimmed" : "",
          mark ? "node-diff--" + mark.status : "",
        ]
          .filter(Boolean)
          .join(" ") || undefined,
        style: { ...node.style, opacity: dimmed ? 0.22 : 1 },
        data: mark ? { ...node.data, __diff: mark } as BoardNode["data"] : node.data,
      };
      cards?.set(node, { selected, dimmed, status, fields, draw });
      return draw;
    });
    return { drawn: ghostNodes.length ? [...drawn, ...ghostNodes] : drawn, cards };
  }, [nodes, selectedId, visible, diffMarks, ghostNodes, reuseScope]);
  const drawnNodes = nodeProjection.drawn;
  // An abandoned or concurrent render never publishes cache entries.
  useLayoutEffect(() => {
    committed.current = reuseScope && nodeProjection.cards ? {
      scope: reuseScope, nodes, edgeInputs, normalEdges, cards: nodeProjection.cards,
      wires: new Map(edges.map((edge, i) => [edge, normalEdges[i]])),
    } : null;
  }, [reuseScope, nodes, edges, edgeInputs, normalEdges, nodeProjection]);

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
    const simulated = (routedSummary?.trace ?? []).filter(
      (entry) => entry.route === caseArm.arm || (caseArm.arm === "exception" && entry.disposition === "held"),
    );
    const count = edge ? routedCountFor(edge, nodes, routedSummary)?.count ?? null : null;
    return { ...caseArm, edge, rows, simulated, count };
  }, [caseArm, edges, nodes, routedSummary]);

  const lane = live?.tools.lane;
  const proposal = useMemo(() => lane ? proposalGraph(drawnNodes as BoardNode[], drawnEdges, lane) : null,
    [drawnNodes, drawnEdges, lane]);
  return (
    <div ref={host} className="board" id="board" tabIndex={-1} aria-label="Blueprint canvas"
      onClickCapture={e=>{if((e.target as Element).closest(".react-flow__controls")) navigate();}}>
      <ReactFlow
        nodes={proposal?.nodes ?? drawnNodes}
        edges={proposal?.edges ?? drawnEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={reviewing ? undefined : onNodesChange}
        onEdgesChange={reviewing ? undefined : onEdgesChange}
        elementsSelectable={!reviewing}
        // React Flow disables pointer events on a read-only node if it has no
        // click handler. Keep the child Probe button reachable for stacking.
        onNodeClick={(_event, node) => { if (!reviewing) select(node.id); }}
        onEdgeClick={reviewing ? undefined : (_event, edge) => selectEdge(edge.id)}
        onPaneClick={reviewing ? undefined : () => select(null)}
        onConnect={readOnlyPlan || live?.sandbox ? undefined : onConnect}
        nodesConnectable={!readOnlyPlan && !live?.sandbox}
        nodesDraggable={!readOnlyPlan && !live?.sandbox}
        deleteKeyCode={null}
        onMoveStart={event=>{if(event) navigate();}}
        zoomOnScroll={false}
        preventScrolling={false}
        connectOnClick={false}
        onInit={(instance) => {
          // React Flow measures node boxes after the first paint; fit once more
          // so the widest card is not clipped under the inspector.
          if (!live) window.requestAnimationFrame(() => instance.fitView({ padding: 0.18 }));
        }}
        connectionLineStyle={{ stroke: "#454a45", strokeWidth: 1.6 }}
        fitView
        fitViewOptions={{ padding: live ? 0.13 : 0.18 }}
        minZoom={readOnlyPlan ? 0.14 : 0.3}
        maxZoom={1.6}
        proOptions={{ hideAttribution: true }}
      >
        {live && <BoardViewport host={host} identity={identity} focus={proposal?.focus} moves={cameraMoves} refit={refit} />}
        <Background gap={22} size={1} color="#d8d2c4" />
        <Controls showInteractive={false} />
      </ReactFlow>

      {live && proposal && <button id="board-refit" type="button" className="button button--quiet"
        onClick={()=>{navigate();refit.current?.();}}>Fit this experiment</button>}
      {live && !live.masked && selectedId && <span className="board-selected" aria-hidden="true">
        {nodes.find(n=>n.id===selectedId)?.data.title}</span>}
      {diffOverlay ? (
        <aside
          className="diff-legend"
          id="board-diff"
          aria-label="Baseline difference"
          data-generation={diffOverlay.generation}
          data-added={diffOverlay.diff.nodes.added.length}
          data-removed={diffOverlay.diff.nodes.removed.length}
          data-changed={diffOverlay.diff.nodes.changed.length}
          data-edges-added={diffOverlay.diff.edges.added.length}
          data-edges-removed={diffOverlay.diff.edges.removed.length}
          data-edges-changed={diffOverlay.diff.edges.changed.length}
        >
          <header className="diff-legend__head">
            <h3>Baseline vs trial</h3>
            <span className="small muted">read-only · {diffOverlay.baselineName}</span>
          </header>
          <ul className="diff-legend__keys">
            <li data-diff-key="added">
              <span className="diff-swatch diff-swatch--added" aria-hidden="true" />
              Added <strong>{diffOverlay.diff.nodes.added.length}</strong>
            </li>
            <li data-diff-key="removed">
              <span className="diff-swatch diff-swatch--removed" aria-hidden="true" />
              Removed <strong>{diffOverlay.diff.nodes.removed.length}</strong>
            </li>
            <li data-diff-key="changed">
              <span className="diff-swatch diff-swatch--changed" aria-hidden="true" />
              Changed <strong>{diffOverlay.diff.nodes.changed.length}</strong>
            </li>
          </ul>
          <p className="small muted diff-legend__edges">
            Wires: +{diffOverlay.diff.edges.added.length} added, −
            {diffOverlay.diff.edges.removed.length} removed,{" "}
            {diffOverlay.diff.edges.changed.length} changed.
          </p>
          <button
            id="baseline-toggle"
            type="button"
            className="button button--quiet small"
            aria-pressed={diffOverlay.showRemoved}
            onClick={diffOverlay.onToggleRemoved}
          >
            {diffOverlay.showRemoved ? "Hide removed cards" : "Show removed cards"}
          </button>
          <p className="small muted">
            Removed baseline cards stay where the baseline had them, at this zoom. A tick
            marks a wire the trial added; a crossed wire marks one it removed.
          </p>
        </aside>
      ) : null}

      {pending && !live?.sandbox ? (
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

      {insertEdge && !live?.sandbox ? (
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

      {caseSet && !live?.masked && !reviewing ? (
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
          ) : caseSet.simulated.length > 0 ? (
            <ul id="route-case-rows">
              {caseSet.simulated.slice(0, 25).map((entry) => (
                <li key={entry.id} data-case={entry.id} data-outcome={entry.disposition}>
                  <strong>{entry.id}</strong> · {entry.disposition}
                  {entry.heldAt ? ` (held at ${entry.heldAt})` : ""}
                  {entry.rejectedAt ? ` (rejected at ${entry.rejectedAt})` : ""}
                  {entry.deferredAt ? ` (deferred at ${entry.deferredAt})` : ""}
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
