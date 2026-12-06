import { create } from "zustand";
import {
  applyEdgeChanges,
  applyNodeChanges,
  type EdgeChange,
  type NodeChange,
} from "@xyflow/react";
import { api, ApiError, type FieldLog, type SourceSummary } from "../api/client";
import { relationForHandles, validateConnection } from "../domain/connections";
import { seedEdges, seedNodes } from "../domain/seed";
import { fromGraphPayload, toGraphPayload } from "../domain/snapshot";
import type { BoardEdge, BoardNode, CardData, Relation } from "../domain/types";

export type Route = "individual" | "pooled";
export type Prediction = "individual" | "pooled" | "neither";
export type SaveState = "idle" | "saving" | "saved" | "unsaved" | "conflict" | "error";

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

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let inFlight = false;
let pendingSave = false;
let lastSaved = "";

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}

function snapshot(nodes: BoardNode[], edges: BoardEdge[]): string {
  return JSON.stringify(toGraphPayload(nodes, edges));
}

function routeOf(nodes: BoardNode[]): Route {
  const process = nodes.find((node) => node.data.family === "process");
  return (process?.data.batchSize ?? 1) > 1 ? "pooled" : "individual";
}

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

  hydrated: boolean;
  blueprintId: string | null;
  branchId: string | null;
  rev: number;
  saveState: SaveState;
  saveError: string | null;
  sources: SourceSummary[];
  logs: FieldLog[];

  hydrate: () => Promise<void>;
  startSeed: () => Promise<void>;
  touch: () => void;
  saveNow: () => Promise<void>;
  retrySave: () => Promise<void>;
  reloadSaved: () => Promise<void>;
  refreshSources: () => Promise<void>;
  refreshLogs: () => Promise<void>;
  addSource: (input: {
    title: string;
    text: string;
    author?: string | null;
    source_type?: string;
    captured_at?: string | null;
    as_of?: string | null;
    url?: string | null;
    share_scope?: "private" | "shareable";
  }) => Promise<SourceSummary>;
  addLog: (input: {
    node_id: string;
    input_key?: string | null;
    source_id?: string | null;
    observed_at: string;
    contact_role?: string | null;
    question_id?: string | null;
    source_type: string;
    sample_scope: string;
    observation: string;
    value_text?: string | null;
    unit?: string | null;
    numerator?: number | null;
    denominator?: number | null;
    verdict: "supported" | "contradicted" | "unresolved";
    share_scope?: "private" | "shareable";
  }) => Promise<FieldLog>;
  applyLogInput: (log: FieldLog) => void;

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

  hydrated: false,
  blueprintId: null,
  branchId: null,
  rev: 0,
  saveState: "idle",
  saveError: null,
  sources: [],
  logs: [],

  hydrate: async () => {
    try {
      const state = await api.state();
      if (!state.blueprint || !state.branch) {
        set({ hydrated: true, blueprintId: null, branchId: null, saveState: "idle" });
        return;
      }
      const graph = fromGraphPayload(state.branch.graph);
      lastSaved = snapshot(graph.nodes, graph.edges);
      set({
        hydrated: true,
        blueprintId: state.blueprint.id,
        branchId: state.branch.id,
        rev: state.branch.rev,
        title: state.blueprint.title,
        nodes: graph.nodes,
        edges: graph.edges,
        requestedUnits: graph.requestedUnits,
        route: routeOf(graph.nodes),
        sources: state.sources,
        saveState: "saved",
        saveError: null,
        selectedId: null,
        predictOpen: false,
        prediction: null,
      });
      await get().refreshLogs();
    } catch (error) {
      set({ hydrated: true, saveState: "error", saveError: message(error) });
    }
  },

  startSeed: async () => {
    const payload = toGraphPayload(seedNodes, seedEdges);
    try {
      const created = await api.createBlueprint({
        title: "Shelf labels — one week",
        graph: payload,
      });
      lastSaved = JSON.stringify(payload);
      set({
        hydrated: true,
        blueprintId: created.blueprint.id,
        branchId: created.branch_id,
        rev: created.rev,
        title: created.blueprint.title,
        nodes: seedNodes,
        edges: seedEdges,
        requestedUnits: 6,
        route: "individual",
        selectedId: null,
        predictOpen: false,
        prediction: null,
        connectError: null,
        nextNodeNumber: 1,
        focusMode: false,
        sources: [],
        logs: [],
        saveState: "saved",
        saveError: null,
      });
    } catch (error) {
      set({ saveState: "error", saveError: message(error) });
    }
  },

  touch: () => {
    if (!get().branchId) return;
    set({ saveState: "unsaved" });
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void get().saveNow();
    }, 500);
  },

  saveNow: async () => {
    const state = get();
    if (!state.branchId) return;
    const payload = toGraphPayload(state.nodes, state.edges);
    const fingerprint = JSON.stringify(payload);
    if (fingerprint === lastSaved) {
      set({ saveState: "saved", saveError: null });
      return;
    }
    if (inFlight) {
      pendingSave = true;
      return;
    }
    inFlight = true;
    set({ saveState: "saving", saveError: null });
    let succeeded = false;
    try {
      const response = await api.saveBranch(state.branchId, state.rev, payload);
      lastSaved = fingerprint;
      set({ rev: response.rev, saveState: "saved" });
      succeeded = true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        set({ saveState: "conflict", saveError: error.message });
      } else {
        set({ saveState: "error", saveError: message(error) });
      }
      pendingSave = false;
    } finally {
      inFlight = false;
    }
    const again = pendingSave || (succeeded && snapshot(get().nodes, get().edges) !== lastSaved);
    pendingSave = false;
    if (again) {
      void get().saveNow();
    }
  },

  retrySave: async () => {
    const state = get();
    if (!state.branchId) return;
    try {
      const branch = await api.readBranch(state.branchId);
      set({ rev: branch.rev, saveState: "unsaved", saveError: null });
      await get().saveNow();
    } catch (error) {
      set({ saveState: "error", saveError: message(error) });
    }
  },

  reloadSaved: async () => {
    const state = get();
    if (!state.branchId) return;
    try {
      const branch = await api.readBranch(state.branchId);
      const graph = fromGraphPayload(branch.graph);
      lastSaved = snapshot(graph.nodes, graph.edges);
      set({
        rev: branch.rev,
        nodes: graph.nodes,
        edges: graph.edges,
        requestedUnits: graph.requestedUnits,
        route: routeOf(graph.nodes),
        saveState: "saved",
        saveError: null,
        selectedId: null,
      });
    } catch (error) {
      set({ saveState: "error", saveError: message(error) });
    }
  },

  refreshSources: async () => {
    const blueprintId = get().blueprintId;
    if (!blueprintId) return;
    const response = await api.listSources(blueprintId);
    set({ sources: response.items });
  },

  refreshLogs: async () => {
    const branchId = get().branchId;
    if (!branchId) return;
    const response = await api.listLogs(branchId);
    set({ logs: response.items });
  },

  addSource: async (input) => {
    const blueprintId = get().blueprintId;
    if (!blueprintId) throw new Error("Start a blueprint before adding a source.");
    const source = await api.addSource(blueprintId, input);
    await get().refreshSources();
    return source;
  },

  addLog: async (input) => {
    await get().saveNow();
    const state = get();
    if (!state.branchId) throw new Error("Start a blueprint before adding a log.");
    const log = await api.addLog(state.branchId, { ...input, base_rev: state.rev });
    await get().refreshLogs();
    return log;
  },

  applyLogInput: (log) => {
    if (!log.input_key || log.value_text === null) return;
    const value = Number(log.value_text);
    if (!Number.isFinite(value) || value < 0) return;
    const node = get().nodes.find((candidate) => candidate.id === log.node_id);
    if (!node) return;
    const patch: Partial<CardData> = {};
    if (log.input_key === "activeSeconds") patch.activeSeconds = Math.round(value);
    else if (log.input_key === "setupSeconds") patch.setupSeconds = Math.round(value);
    else if (log.input_key === "availableSeconds") patch.availableSeconds = Math.round(value);
    else if (log.input_key === "unitPriceCents") patch.unitPriceCents = Math.round(value);
    else if (log.input_key === "fixedWeeklyCents") patch.fixedWeeklyCents = Math.round(value);
    else if (log.input_key === "requestedUnits") patch.requestedUnits = Math.round(value);
    else return;
    get().updateNodeData(log.node_id, patch);
  },

  setRequestedUnits: (units) => {
    const clamped = Math.max(0, Math.min(10_000, Math.trunc(units) || 0));
    set((state) => ({
      requestedUnits: clamped,
      nodes: state.nodes.map((node) =>
        node.data.family === "demand"
          ? { ...node, data: { ...node.data, requestedUnits: clamped } }
          : node,
      ),
    }));
    get().touch();
  },

  setRoute: (route) => {
    set((state) => ({
      route,
      nodes: state.nodes.map((node) =>
        node.id === "print"
          ? { ...node, data: { ...node.data, ...ROUTE_PRESETS[route] } }
          : node,
      ),
    }));
    get().touch();
  },

  select: (id) => set({ selectedId: id }),
  toggleFocus: () => set((state) => ({ focusMode: !state.focusMode })),

  onNodesChange: (changes) => {
    set((state) => ({ nodes: applyNodeChanges<BoardNode>(changes, state.nodes) }));
    if (changes.some((change) => ["position", "remove", "add", "replace"].includes(change.type))) {
      get().touch();
    }
  },

  onEdgesChange: (changes) => {
    set((state) => ({ edges: applyEdgeChanges<BoardEdge>(changes, state.edges) }));
    if (changes.some((change) => ["remove", "add", "replace"].includes(change.type))) {
      get().touch();
    }
  },

  updateNodeData: (id, patch) => {
    set((state) => ({
      nodes: state.nodes.map((node) =>
        node.id === id ? { ...node, data: { ...node.data, ...patch } } : node,
      ),
    }));
    get().touch();
  },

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
    get().touch();
    return id;
  },

  deleteNode: (id) => {
    set((state) => ({
      nodes: state.nodes.filter((node) => node.id !== id),
      edges: state.edges.filter((edge) => edge.source !== id && edge.target !== id),
      selectedId: state.selectedId === id ? null : state.selectedId,
    }));
    get().touch();
  },

  deleteEdge: (id) => {
    set((state) => ({
      edges: state.edges.filter((edge) => edge.id !== id),
      connectError: null,
    }));
    get().touch();
  },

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
    get().touch();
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
