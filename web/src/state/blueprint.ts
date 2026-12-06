import { create } from "zustand";
import {
  applyEdgeChanges,
  applyNodeChanges,
  type EdgeChange,
  type NodeChange,
} from "@xyflow/react";
import { relationForHandles, validateConnection } from "../domain/connections";
import { seedEdges, seedNodes } from "../domain/seed";
import type { BoardEdge, BoardNode, CardData, Relation } from "../domain/types";

export type Route = "individual" | "pooled";
export type Prediction = "individual" | "pooled" | "neither";

export const ROUTE_PRESETS: Record<Route, Partial<CardData>> = {
  individual: {
    title: "Print labels",
    batchSize: 1,
    activeSeconds: 720,
    setupSeconds: 0,
    unitCents: 2700,
    setupCents: 0,
  },
  pooled: {
    title: "Print labels — pooled run",
    batchSize: 10,
    activeSeconds: 480,
    setupSeconds: 960,
    unitCents: 2100,
    setupCents: 7200,
  },
};

type BlueprintState = {
  title: string;
  route: Route;
  requestedUnits: number;
  nodes: BoardNode[];
  edges: BoardEdge[];
  selectedId: string | null;
  predictOpen: boolean;
  prediction: Prediction | null;
  connectError: string | null;
  nextNodeNumber: number;
  focusMode: boolean;

  setRequestedUnits: (units: number) => void;
  setRoute: (route: Route) => void;
  select: (id: string | null) => void;
  toggleFocus: () => void;
  onNodesChange: (changes: NodeChange<BoardNode>[]) => void;
  onEdgesChange: (changes: EdgeChange<BoardEdge>[]) => void;
  updateNodeData: (id: string, patch: Partial<CardData>) => void;
  addProcess: () => string;
  deleteNode: (id: string) => void;
  deleteEdge: (id: string) => void;
  connect: (sourceId: string, targetId: string, relation: Relation) => boolean;
  connectFromConnection: (connection: {
    source: string | null;
    target: string | null;
    sourceHandle?: string | null;
    targetHandle?: string | null;
  }) => boolean;
  clearConnectError: () => void;
  openPredict: () => void;
  answerPredict: (prediction: Prediction) => void;
};

export const useBlueprint = create<BlueprintState>((set, get) => ({
  title: "Shelf labels — one week",
  route: "individual",
  requestedUnits: 6,
  nodes: seedNodes,
  edges: seedEdges,
  selectedId: null,
  predictOpen: false,
  prediction: null,
  connectError: null,
  nextNodeNumber: 1,
  focusMode: false,

  setRequestedUnits: (units) =>
    set((state) => ({
      requestedUnits: Math.max(0, Math.min(10_000, Math.trunc(units) || 0)),
      nodes: state.nodes.map((node) =>
        node.data.family === "demand"
          ? { ...node, data: { ...node.data, requestedUnits: Math.max(0, Math.min(10_000, Math.trunc(units) || 0)) } }
          : node,
      ),
    })),

  setRoute: (route) =>
    set((state) => ({
      route,
      nodes: state.nodes.map((node) =>
        node.id === "print"
          ? { ...node, data: { ...node.data, ...ROUTE_PRESETS[route] } }
          : node,
      ),
    })),

  select: (id) => set({ selectedId: id }),
  toggleFocus: () => set((state) => ({ focusMode: !state.focusMode })),

  onNodesChange: (changes) =>
    set((state) => ({ nodes: applyNodeChanges<BoardNode>(changes, state.nodes) })),

  onEdgesChange: (changes) =>
    set((state) => ({ edges: applyEdgeChanges<BoardEdge>(changes, state.edges) })),

  updateNodeData: (id, patch) =>
    set((state) => ({
      nodes: state.nodes.map((node) =>
        node.id === id ? { ...node, data: { ...node.data, ...patch } } : node,
      ),
    })),

  addProcess: () => {
    const number = get().nextNodeNumber;
    const id = `step-${number}`;
    const node: BoardNode = {
      id,
      type: "card",
      position: { x: 120 + (number - 1) * 36, y: 440 },
      data: {
        family: "process",
        title: `New step ${number}`,
        actor: "Shop operator",
        tag: "Rule Check",
        artifactIn: "Order detail",
        artifactOut: "Checked order",
        owner: "Shop operator",
        resourceId: "operator",
        batchSize: 1,
        activeSeconds: 300,
        setupSeconds: 0,
        rateCentsPerHour: 4500,
        reworkBps: 0,
        unitCents: 0,
        repeatCents: 0,
        setupCents: 0,
      },
    };
    set((state) => ({
      nodes: [...state.nodes, node],
      selectedId: id,
      nextNodeNumber: number + 1,
      connectError: null,
    }));
    return id;
  },

  deleteNode: (id) =>
    set((state) => ({
      nodes: state.nodes.filter((node) => node.id !== id),
      edges: state.edges.filter((edge) => edge.source !== id && edge.target !== id),
      selectedId: state.selectedId === id ? null : state.selectedId,
    })),

  deleteEdge: (id) =>
    set((state) => ({
      edges: state.edges.filter((edge) => edge.id !== id),
      connectError: null,
    })),

  connect: (sourceId, targetId, relation) => {
    const state = get();
    const check = validateConnection(state.nodes, state.edges, { sourceId, targetId, relation });
    if (!check.ok) {
      set({ connectError: check.message });
      return false;
    }
    const edge: BoardEdge = {
      id: `wire-${relation}-${sourceId}-${targetId}`,
      source: sourceId,
      target: targetId,
      sourceHandle: check.sourceHandle,
      targetHandle: check.targetHandle,
      relation,
    };
    set({ edges: [...state.edges, edge], connectError: null, selectedId: null });
    return true;
  },

  connectFromConnection: (connection) => {
    const relation = relationForHandles(connection.sourceHandle, connection.targetHandle);
    if (!connection.source || !connection.target) {
      set({ connectError: "A wire needs both ends." });
      return false;
    }
    if (!relation) {
      set({
        connectError:
          "Those two ports do not carry a known relation. Join volume_out to volume_in, resource_out to resource_in, evidence_out to evidence_in, or action_out to action_in.",
      });
      return false;
    }
    return get().connect(connection.source, connection.target, relation);
  },

  clearConnectError: () => set({ connectError: null }),

  openPredict: () => set({ predictOpen: true, prediction: null }),
  answerPredict: (prediction) => set({ prediction }),
}));
