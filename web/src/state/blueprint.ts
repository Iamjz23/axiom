import { create } from "zustand";
import {
  applyEdgeChanges,
  applyNodeChanges,
  type EdgeChange,
  type NodeChange,
} from "@xyflow/react";
import { seedEdges, seedNodes } from "../domain/seed";
import type { BoardEdge, BoardNode, CardData } from "../domain/types";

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

  setRequestedUnits: (units: number) => void;
  setRoute: (route: Route) => void;
  select: (id: string | null) => void;
  onNodesChange: (changes: NodeChange<BoardNode>[]) => void;
  onEdgesChange: (changes: EdgeChange<BoardEdge>[]) => void;
  updateNodeData: (id: string, patch: Partial<CardData>) => void;
  openPredict: () => void;
  answerPredict: (prediction: Prediction) => void;
};

export const useBlueprint = create<BlueprintState>((set) => ({
  title: "Shelf labels — one week",
  route: "individual",
  requestedUnits: 6,
  nodes: seedNodes,
  edges: seedEdges,
  selectedId: null,
  predictOpen: false,
  prediction: null,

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

  openPredict: () => set({ predictOpen: true, prediction: null }),
  answerPredict: (prediction) => set({ prediction }),
}));
