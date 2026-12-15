import {beginLogRead,beginIntentRead,invalidateStudy} from "./studyScope";
import { create } from "zustand";
import { BranchSession, bounded, matchesFork, snapshot, type SaveState } from "./branchSession";
import { createPrivateCase } from "../api/caseIntake";
import { pushHistory, recordEdit, travelEdit, type GraphSnapshot } from "./edits";
import {
  applyEdgeChanges,
  applyNodeChanges,
  type EdgeChange,
  type NodeChange,
} from "@xyflow/react";
import { api, ApiError, type BranchMeta, type BlueprintListItem, type DecisionRun, type DrillAttempt, type FieldLog, type SourceSummary } from "../api/client";
import { relationForHandles } from "../domain/connections";
import { convertQuantity, isQuantity } from "../domain/fieldlog";
import { freezePrediction, type PredictionCase, type PredictionKey } from "../domain/predict";
import { applyPreview, previewMechanism } from "../domain/mechanisms";
import { seedEdges, seedNodes } from "../domain/seed";
import { startModeOf, type Intent, type IntentFields, type IntentSaveResult } from "../domain/intent";
import {
  PENDING_SOURCE_NOTICE,
  newSourceIdentity,
  pendingStateFor,
  type PendingSource,
} from "./pendingSource";
import { detectPack, packRef } from "../domain/packs";
import type { PackRef } from "../domain/packs/manifest";
import { seedFor, seedFromPack, type Seed, type SeedKind } from "../domain/seeds";
import { fromBoardPayload, toGraphPayload, type GraphPayload } from "../domain/snapshot";
import { previewPlan, previewVectorPlan, type PlanSettings, type VectorSettings } from "../domain/planUpgrade";
import { editQuickBar, reviseConfidence, type QuickBarInput, type StudioMeta, type StudioStart } from "../domain/studio";
import { studioTemplate } from "../domain/studioTemplates";
import { editInline } from "../domain/inlineControl";
import { previewGhost, type GhostInput } from "../domain/synthesis";
import { projectProbe } from "../domain/probe";
import { stableStringify } from "../domain/stress";
import { beginLayer, captureLayer, clearLayer, previewLayer, restoreLayer, type WhatIf } from "../domain/whatIf";
import type { Branch } from "../api/client";
import {
  applyPlan,
  describeRejection,
  legalTargets,
  planConnect,
  planInsert,
  type RouteGraph,
  type RoutePlan,
} from "../domain/routeEdit";
import type { BoardEdge, BoardNode, CardData, ContextLabel, Lens, Relation } from "../domain/types";
import { useWorkspace } from "./workspace";
import { nearestSurvivor, survivorMessage } from "../domain/survivor";

/** The selected wire belongs to the board on screen; any change of board or edit drops it. */
function clearSelectedEdge(): void {
  useWorkspace.getState().setSelectedEdge(null);
}

/**
 * W4a.6: when the selected card (or wire) is removed, the nearest survivor in
 * the previous graph becomes the selection, a focus request is queued for the
 * survivor card, and the survivor message waits for the live region. Pure
 * inputs in, workspace requests out: DOM focus itself stays in Blueprint.tsx.
 * No selection, or a selection that survived, requests nothing.
 */
function rescueSelection(input: {
  prevNodes: BoardNode[];
  prevEdges: BoardEdge[];
  prevSelectedId: string | null;
  prevSelectedEdgeId: string | null;
  removedIds: string[];
  nextNodes: BoardNode[];
  nextEdges: BoardEdge[];
  cause?: "removed" | "refresh";
}): { survivorId: string | null; requested: boolean } {
  const selected = input.prevSelectedId ?? input.prevSelectedEdgeId;
  if (!selected) return { survivorId: null, requested: false };
  if (input.prevSelectedId && input.nextNodes.some((node) => node.id === input.prevSelectedId)) {
    return { survivorId: input.prevSelectedId, requested: false };
  }
  if (!input.prevSelectedId && input.nextEdges.some((edge) => edge.id === input.prevSelectedEdgeId)) {
    return { survivorId: null, requested: false };
  }
  const prev = { nodes: input.prevNodes, edges: input.prevEdges, selectedId: selected };
  const survivorId = nearestSurvivor(prev, input.removedIds, { nodes: input.nextNodes });
  const ws = useWorkspace.getState();
  ws.setPendingAnnouncement(
    survivorMessage({
      prev,
      removedIds: input.removedIds,
      survivorId,
      next: { nodes: input.nextNodes },
      cause: input.cause,
    }),
  );
  if (survivorId) ws.requestNodeFocus(survivorId);
  return { survivorId, requested: true };
}

export type Route = "individual" | "pooled";
export type Prediction = PredictionKey;
export type { SaveState, GraphSnapshot };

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

const ROUTE_PROMISE: Record<Route, number> = { individual: 2, pooled: 5 };

// Only the exact new-project command may be acknowledged. A blind 409
// "exists" cannot distinguish a lost response from an unrelated source.
const PASTE_CHANGED = "Source not confirmed. Check the saved project and its current sources.";
async function writePendingSource(pending: PendingSource): Promise<void> {
  const saved = await api.addSource(pending.blueprintId, {
    branch_id: pending.branchId,
    base_rev: pending.baseRev,
    title: pending.title,
    text: pending.text,
    source_type: pending.sourceType,
    share_scope: pending.shareScope,
    source_id: pending.sourceId,
    source_key: pending.sourceKey,
    author: pending.author,
    url: pending.url,
  });
  if (saved?.id !== pending.sourceId || saved.source_key !== pending.sourceKey || saved.version !== 1 ||
      saved.share_scope !== pending.shareScope || saved.title !== pending.title || saved.source_type !== pending.sourceType) {
    throw new ApiError(409, "paste_changed", PASTE_CHANGED);
  }
}

const pasteDenied = (error: unknown) =>
  error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408;

/**
 * UX-01: the intent names the source the board began from. The source row is
 * written after the board, so the link is a second, compare-and-swap write; a
 * failure leaves the intent as declared rather than failing the start.
 */
async function linkIntentToSource(blueprintId: string, sourceId: string, active: () => boolean): Promise<void> {
  try {
    const stored = await api.readIntent(blueprintId);
    const current = stored.intent;
    if (!active() || !current || stored.rev === null || current.source_id) return;
    if (current.start_mode !== "private") return;
    const saved = await api.saveIntent(blueprintId, {
      path: current.path,
      decision: current.decision,
      decision_owner: current.decision_owner,
      evidence: current.evidence,
      day_end_artifact: current.day_end_artifact,
      start_mode: current.start_mode,
      pack_id: current.pack_id,
      source_id: sourceId,
      base_rev: stored.rev,
    });
    if (active()) {
      useBlueprint.setState({ intent: saved.intent, intentRev: saved.rev });
    }
  } catch {
    // The declaration stays valid without the link.
  }
}

const RECENTS_KEY = "axiom:recents";

function readRecents(): Record<string, number> {
  if (typeof localStorage === "undefined") return {};
  try {
    return JSON.parse(localStorage.getItem(RECENTS_KEY) ?? "{}") as Record<string, number>;
  } catch {
    return {};
  }
}

function rememberProject(id: string | null | undefined): void {
  if (!id || typeof localStorage === "undefined") return;
  try {
    const recents = readRecents();
    recents[id] = Date.now();
    localStorage.setItem(RECENTS_KEY, JSON.stringify(recents));
  } catch {
    // Local storage is optional; the API order remains the fallback.
  }
}

function emptyProjectState() {
  return {
    ...studioSession(),
    hydrated: true,
    blueprintId: null,
    branchId: null,
    title: "",
    nodes: [],
    edges: [],
    requestedUnits: 0,
    route: "individual" as const,
    selectedId: null,
    predictOpen: false,
    prediction: null,
    predictCase: null,
    branches: [],
    sources: [],
    logs: [],
    drills: [],
    privateLogCount: 0,
    intent: null,
    intentRev: null,
    latestRun: null,
    saveState: "idle" as const,
    saveError: null,
  };
}

/**
 * A saved graph names its catalog case by id prefix, so a reload, a fork or a
 * project switch restores the industry, unit and metric without a second record.
 */
function packRefOf(nodes: BoardNode[]): PackRef | null {
  const pack = detectPack(nodes);
  // The whole case contract travels with the project: the artifact, the
  // exception, the rival, the reversing observation and the limits.
  return pack ? packRef(pack) : null;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}

type StudioInfo = Awaited<ReturnType<typeof api.readStudio>>;

/** Undo stacks and quote confidence never cross the boundary between two boards. */
function studioSession(version: GraphPayload["schema_version"] = 1, info?: StudioInfo) {
  return {
    whatIf: null,
    graphVersion: version,
    studioMeta: info?.meta ?? null,
    groundTruthBranchId: info?.ground_truth_branch_id ?? null,
    practiceBranchId: info?.practice_branch_id ?? null,
    deletingBranchId: null, conflictRev: null, saveUnconfirmed: false,
    history: [], future: [], lastEditKey: null, lastEditAt: 0,
  };
}

/** An immutable practice branch is synthetic, not evidence of observed work. */
export function isPracticeOriginal(state: Pick<BlueprintState, "branchId" | "practiceBranchId">): boolean {
  return !!state.branchId && state.branchId === state.practiceBranchId;
}

function protectedOriginal(state: Partial<BlueprintState>): boolean {
  return !!state.branchId && (state.branchId === state.groundTruthBranchId || state.branchId === state.practiceBranchId);
}

function readOnly(state: BlueprintState): boolean {
  const confirming = (state.saveState === "saving" || state.saveUnconfirmed) && !state.parentId &&
    state.nodes.some((node) => node.data.family === "decision" && node.data.observedCases?.length);
  return !!state.whatIf || !!state.branchId && (confirming || protectedOriginal(state) ||
    state.branchId === state.deletingBranchId);
}

const PREVIEW_ONLY = "Save or revert the What-If layer before continuing.";

function editableControl(state: BlueprintState) {
  if (state.graphVersion >= 3) throw new Error("Edit both decisions in the plan editor.");
  if (state.whatIf && state.whatIf.status !== "preview") throw new Error("Finish saving or revert this What-If layer.");
  if (state.saveState === "conflict" || state.saveState === "error" || state.deletingBranchId ||
      (readOnly(state) && !state.whatIf && !protectedOriginal(state))) {
    throw new Error("Resolve the current change before editing.");
  }
}

function routeOf(nodes: BoardNode[]): Route {
  const process = nodes.find((node) => node.data.family === "process");
  return (process?.data.batchSize ?? 1) > 1 ? "pooled" : "individual";
}

function nextNodeNumberFrom(nodes: BoardNode[]): number {
  let next = 1;
  for (const node of nodes) {
    const match = node.id.match(/^(?:step|review|evidence|question)-(\d+)$/);
    if (match) next = Math.max(next, Number(match[1]) + 1);
  }
  return next;
}

type InsertKind = "process" | "split";

/** One previewed insertion. A null plan always carries the sentence to announce. */
export type InsertPreview = {
  kind: InsertKind;
  plan: RoutePlan | null;
  error: string | null;
};

function titleOf(nodes: BoardNode[], id: string | null | undefined): string {
  const node = id ? nodes.find((candidate) => candidate.id === id) : undefined;
  const title = node?.data.title;
  return typeof title === "string" && title.trim() ? title : (id ?? "a card");
}

function freshEdgeId(base: string, edges: BoardEdge[]): string {
  let id = base;
  let counter = 2;
  const taken = new Set(edges.map((edge) => edge.id));
  while (taken.has(id)) {
    id = `${base}-${counter}`;
    counter += 1;
  }
  return id;
}

function processNodeFor(
  nodes: BoardNode[],
  edge: BoardEdge,
  number: number,
): BoardNode {
  const target = nodes.find((node) => node.id === edge.target);
  const source = nodes.find((node) => node.id === edge.source);
  const pool = nodes.find((node) => node.data.family === "constraint");
  const resourceId = target?.data.resourceId ?? pool?.data.resourceId ?? pool?.id ?? "operator";
  const x =
    source && target ? Math.round((source.position.x + target.position.x) / 2) : (target?.position.x ?? 40) + 40;
  const y =
    source && target ? Math.round((source.position.y + target.position.y) / 2) + 24 : (target?.position.y ?? 40) + 80;
  return {
    id: `step-${number}`,
    type: "card",
    position: { x, y },
    data: {
      family: "process",
      title: `New step ${number}`,
      actor: target?.data.actor ?? "Shop operator",
      tag: "Rule Check",
      artifactIn: target?.data.artifactIn ?? "Order detail",
      artifactOut: "Checked order",
      owner: target?.data.owner ?? "Shop operator",
      resourceId,
      batchSize: 1,
      activeSeconds: 300,
      setupSeconds: 0,
      rateCentsPerHour: target?.data.rateCentsPerHour ?? 4500,
      reworkBps: 0,
      unitCents: 0,
      repeatCents: 0,
      setupCents: 0,
    },
  };
}

/**
 * W5a: a process insertion reuses planInsert, then attaches the new step to the
 * same pool the wire used. One plan means one record() and one undo.
 */
function planProcessInsertion(
  nodes: BoardNode[],
  edges: BoardEdge[],
  edge: BoardEdge,
  number: number,
): InsertPreview {
  const node = processNodeFor(nodes, edge, number);
  const planned = planInsert({ nodes, edges }, edge.id, node);
  if (!planned.ok) {
    return { kind: "process", plan: null, error: describeRejection(planned) };
  }
  const pool = nodes.find(
    (candidate) =>
      candidate.data.family === "constraint" &&
      (candidate.data.resourceId ?? candidate.id) === node.data.resourceId,
  );
  if (pool) {
    planned.addEdges.push({
      id: freshEdgeId(`pool-${node.id}`, [...edges, ...planned.addEdges]),
      source: pool.id,
      target: node.id,
      sourceHandle: "resource_out",
      targetHandle: "resource_in",
      relation: "uses_resource",
    });
  }
  return { kind: "process", plan: planned, error: null };
}

/**
 * W5a: a split insertion keeps the first free arm on the destination step and
 * adds the exception arm beside it, so the compiler sees the whole triage in
 * one plan. This is the wire-specific form of the M3.3 gesture.
 */
function planSplitInsertion(
  nodes: BoardNode[],
  edges: BoardEdge[],
  edge: BoardEdge,
  number: number,
  requestedUnits: number,
): InsertPreview {
  const target = nodes.find((node) => node.id === edge.target);
  const source = nodes.find((node) => node.id === edge.source);
  if (!target || !source) {
    return { kind: "split", plan: null, error: "That wire is no longer on the board." };
  }
  if (target.data.family !== "process") {
    return {
      kind: "split",
      plan: null,
      error: `A split can sit on a volume wire into a process step, not into “${titleOf(nodes, target.id)}”.`,
    };
  }
  if (nodes.some((node) => node.data.family === "decision")) {
    return {
      kind: "split",
      plan: null,
      error: "This version models one split per week; edit the existing split instead.",
    };
  }
  const outgoing = edges.find((candidate) => candidate.relation === "flows_to" && candidate.source === target.id);
  const economics = nodes.find((node) => node.data.family === "economics");
  const after = outgoing?.target ?? economics?.id;
  if (!after) {
    return { kind: "split", plan: null, error: "Add the outcome card first, so both arms have somewhere to end." };
  }
  const splitId = `split-${number}`;
  const exceptionId = `step-${number}`;
  const split: BoardNode = {
    id: splitId,
    type: "card",
    position: { x: target.position.x - 200, y: target.position.y - 120 },
    data: {
      family: "decision",
      title: "Route by receipt match",
      attribute: "receipt_match",
      standardWhen: "verified",
      missing: "hold",
      holdGate: "",
      holdPlacement: "before_exception",
      standardCases: requestedUnits,
      exceptionCases: 0,
      baselineSeconds: target.data.activeSeconds ?? 300,
    },
  };
  const exceptionStep: BoardNode = {
    ...target,
    id: exceptionId,
    position: { x: target.position.x, y: target.position.y + 190 },
    data: {
      ...target.data,
      title: "Exception path",
      activeSeconds: (target.data.activeSeconds ?? 300) * 3,
      batchSize: 1,
      setupSeconds: 0,
      reworkBps: 0,
    },
  };
  const planned = planInsert({ nodes, edges }, edge.id, split);
  if (!planned.ok) {
    return { kind: "split", plan: null, error: describeRejection(planned) };
  }
  const pool =
    nodes.find(
      (node) =>
        node.data.family === "constraint" &&
        (node.data.resourceId ?? node.id) === (target.data.resourceId ?? ""),
    ) ?? nodes.find((node) => node.data.family === "constraint");
  planned.addNodes.push(exceptionStep);
  // The plan is only half-built at this point. Every additional wire goes through
  // the same connection contract as a drag or the two-select form: if the
  // validator would refuse the wire by hand, the insertion refuses it with the
  // same sentence instead of appending an edge the manual gesture cannot make.
  const wiring: RouteGraph = {
    nodes: [...nodes, ...planned.addNodes],
    edges: [
      ...edges.filter((candidate) => !planned.removeEdges.includes(candidate.id)),
      ...planned.addEdges,
    ],
  };
  const append = (
    sourceId: string,
    sourceHandle: string,
    targetId: string,
    targetHandle: string,
    relation: "flows_to" | "uses_resource",
  ): string | null => {
    const wire = planConnect(wiring, sourceId, sourceHandle, targetId, targetHandle, relation);
    if (!wire.ok) return describeRejection(wire);
    const edge = wire.addEdges[0];
    planned.addEdges.push(edge);
    wiring.edges.push(edge);
    return null;
  };
  const exceptionArm = append(splitId, "exception_out", exceptionId, "volume_in", "flows_to");
  if (exceptionArm) return { kind: "split", plan: null, error: exceptionArm };
  const exitArm = append(exceptionId, "volume_out", after, "volume_in", "flows_to");
  if (exitArm) return { kind: "split", plan: null, error: exitArm };
  if (pool) {
    const poolWire = append(pool.id, "resource_out", exceptionId, "resource_in", "uses_resource");
    if (poolWire) return { kind: "split", plan: null, error: poolWire };
  }
  planned.selectId = splitId;
  planned.summary = `Route by receipt match inserted between ${titleOf(nodes, source.id)} and ${titleOf(nodes, target.id)}; “${titleOf(nodes, target.id)}” stays the standard arm and “Exception path” is added.`;
  planned.preview.after = [
    ...planned.preview.after,
    "Route by receipt match (exception arm) → Exception path",
    `Exception path (volume out) → ${titleOf(nodes, after)}`,
  ];
  return { kind: "split", plan: planned, error: null };
}

type BlueprintState = {
  whatIf: WhatIf | null;
  beginInlineEdit: (nodeId: string) => void;
  applyInlineEdit: (nodeId: string, value: number) => void;
  finishInlineEdit: (nodeId: string) => void;
  cancelInlineEdit: (nodeId: string) => void;
  saveWhatIf: (name?: string) => Promise<void>;
  revertWhatIf: () => void;
  studioMeta: StudioMeta | null;
  graphVersion: GraphPayload["schema_version"];
  groundTruthBranchId: string | null;
  practiceBranchId: string | null;
  leavePractice: () => boolean;
  deletingBranchId: string | null;
  refreshStudio: () => Promise<void>;
  startStudio: (input: StudioStart) => Promise<void>;
  importStudio: (raw: string) => Promise<void>;
  startPrivateCase: (input: Parameters<typeof createPrivateCase>[0]) => Promise<void>;
  deleteCurrentBranch: () => Promise<void>;
  applyQuickBar: (input: QuickBarInput) => void;
  title: string;
  route: Route;
  requestedUnits: number;
  nodes: BoardNode[];
  edges: BoardEdge[];
  selectedId: string | null;
  predictOpen: boolean;
  prediction: PredictionKey | null;
  predictCase: PredictionCase | null;
  connectError: string | null;
  nextNodeNumber: number;
  focusMode: boolean;
  lens: Lens;

  hydrated: boolean;
  blueprintId: string | null;
  branchId: string | null;
  rev: number;
  saveState: SaveState;
  saveError: string | null;
  conflictRev: number | null;
  saveUnconfirmed: boolean;
  /** A pasted source that failed to save after its project was created (M1.4). */
  pendingSource: PendingSource | null;
  sourceNotice: string | null;
  sources: SourceSummary[];
  logs: FieldLog[];
  drills: DrillAttempt[];
  privateLogCount: number;
  branches: BranchMeta[];
  branchName: string;
  parentId: string | null;
  projects: BlueprintListItem[];
  /** The catalog case this project came from, when it came from one. */
  pack: PackRef | null;
  /** UX-01: the promise the board was started for, or null on a legacy board. */
  intent: Intent | null;
  /** The intent revision last read; the base for the next compare-and-swap. */
  intentRev: number | null;
  /** The latest frozen decision run, for the return banner and screen. */
  latestRun: DecisionRun | null;

  hydrate: () => Promise<void>;
  startSeed: (kind?: SeedKind, word?: string, intent?: IntentFields) => Promise<void>;
  startPack: (packId: string, intent?: IntentFields) => Promise<void>;
  startCustomCase: (
    input: {
      word: string;
      sourceTitle: string;
      text: string;
      shareScope: "private" | "shareable";
      /** Where the text came from; a public document carries its attribution. */
      origin?: "own" | "public";
      author?: string;
      url?: string;
    },
    intent?: IntentFields,
  ) => Promise<void>;
  createProject: (input: {
    seed: Seed;
    word: string;
    title: string;
    synthetic: string[];
    source?: {
      title: string;
      text: string;
      shareScope: "private" | "shareable";
      origin?: "own" | "public";
      author?: string;
      url?: string;
    };
    /** Attached to the creation call, in the same transaction as the board. */
    intent?: IntentFields;
  }) => Promise<void>;
  refreshIntent: () => Promise<void>;
  saveIntent: (fields: IntentFields, baseRev: number | null) => Promise<IntentSaveResult>;
  markIntentSeen: () => Promise<boolean>;
  refreshLatestRun: () => Promise<void>;
  retryPendingSource: () => Promise<boolean>;
  dismissSourceNotice: () => void;
  refreshProjects: () => Promise<void>;
  renameProject: (id: string, title: string) => Promise<boolean>;
  deleteProject: (id: string) => Promise<boolean>;
  openBlueprint: (id: string) => Promise<boolean>;
  refreshBranches: () => Promise<void>;
  switchBranch: (id: string) => Promise<void>;
  upgradePlan: (input: { branchId: string; baseRev: number; name: string; settings: PlanSettings }) => Promise<string | null>;
  updatePlan: (input: { branchId: string; baseRev: number; settings: PlanSettings }) => boolean;
  upgradeVectorPlan: (input: { branchId: string; baseRev: number; name: string; settings: VectorSettings }) => Promise<string | null>;
  updateVectorPlan: (input: { branchId: string; baseRev: number; settings: VectorSettings }) => boolean;
  forkPlan: (input: { branchId: string; baseRev: number; name: string; settings: PlanSettings | VectorSettings }) => Promise<string | null>;
  forkCurrent: (name: string) => Promise<string | null>;
  acceptGhost: (request: {
    branchId: string; baseRev: number; childId: string; name: string; input: GhostInput;
  }) => Promise<string | null>;
  forkFrom: (branchId: string, name: string) => Promise<string | null>;
  forkPrepared: (input: {
    name: string;
    baseRev: number;
    nodes: BoardNode[];
    edges: BoardEdge[];
  }) => Promise<string | null>;
  touch: () => void;
  saveNow: () => Promise<void>;
  flushSave: () => Promise<void>;
  retrySave: (mode?: "replace") => Promise<void>;
  reloadSaved: () => Promise<void>;
  /** Both return the snapshot they just read, so a caller can build an
   * outward artifact from the SAME read instead of from a later render. */
  refreshSources: () => Promise<SourceSummary[]>;
  refreshLogs: () => Promise<FieldLog[]>;
  refreshDrills: () => Promise<void>;
  addDrill: (input: {
    node_id: string;
    phase: "mechanism" | "transfer";
    family: string;
    variant_id: string;
    input_fingerprint: string;
    answers: Array<string | number>;
    score: number;
    assisted: boolean;
    /** Handbook 8: captured before the answer was revealed. */
    confidence?: "guess" | "unsure" | "fairly" | "certain" | null;
    practice_case_id?: string | null;
    explanation?: string | null;
  }) => Promise<DrillAttempt>;
  addSource: (input: {
    title: string;
    text: string;
    author?: string | null;
    source_type?: string;
    captured_at?: string | null;
    as_of?: string | null;
    url?: string | null;
    share_scope?: "private" | "shareable";
    source_key?: string | null;
    purpose?: string | null;
    region?: string | null;
    applicable_period?: string | null;
    owner_role?: string | null;
    refresh_policy?: string | null;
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
  setLens: (lens: Lens) => void;
  select: (id: string | null) => void;
  /** Select a wire for the inspector. Clears the selected card. */
  selectEdge: (id: string | null) => void;
  toggleFocus: () => void;
  onNodesChange: (changes: NodeChange<BoardNode>[]) => void;
  onEdgesChange: (changes: EdgeChange<BoardEdge>[]) => void;
  updateNodeData: (id: string, patch: Partial<CardData>, options?: { syncRequestedUnits?: number }) => void;
  /**
   * Move one card by a fixed offset: the pointer-free alternative to dragging
   * (W4c). One record() per press, so each nudge is one undo step.
   */
  nudgeNode: (id: string, dx: number, dy: number) => void;
  history: GraphSnapshot[];
  future: GraphSnapshot[];
  lastEditKey: string | null;
  lastEditAt: number;
  record: (key?: string) => void;
  undo: () => void;
  redo: () => void;
  applyGraph: (graph: {
    nodes: BoardNode[];
    edges: BoardEdge[];
    nextNodeNumber: number;
  }) => void;
  addEvidence: (input: {
    title: string;
    quote: string;
    sourceId: string;
    sourceTitle: string;
    sourceStart: number;
    sourceEnd: number;
    sourceSha256: string;
    quoteContext: string;
    attachTo: string | null;
  }) => string;
  addProcess: () => string;
  /** Insert one split with a completed standard and exception arm (M3.3). */
  addDecision: () => string | null;
  /** W5a: preview the insertion a wire's "+" menu would commit. */
  previewInsert: (edgeId: string, kind: InsertKind) => InsertPreview;
  /** W5a: insert a process (or a completed split) on one wire, one transaction. */
  insertProcess: (edgeId: string) => string | null;
  insertSplit: (edgeId?: string) => string | null;
  /** Apply one previewed route plan: one record(), one touch(), one undo. */
  applyRoutePlan: (plan: RoutePlan) => void;
  /** W5a: finish a click-click or keyboard connection from two pins. */
  connectPins: (
    first: { nodeId: string; handle: string; title: string; direction: "in" | "out" },
    second: { nodeId: string; handle: string; title: string; direction: "in" | "out" },
  ) => boolean;
  /** W5b: edit a context annotation without touching the arithmetic. */
  setEdgeContextLabel: (edgeId: string, label: ContextLabel) => void;
  /** Preview and apply a mechanism preset on this route (M4.1). */
  applyMechanism: (
    presetId: string,
    options?: { fork?: boolean },
  ) => {
    status: "applied" | "already_applied" | "fork_previewed" | "rejected";
    previewId: string | null;
    reasons: string[];
  };
  addQuestionCard: (targetId: string, text: string) => string | null;
  deleteNode: (id: string) => void;
  deleteEdge: (id: string) => void;
  connect: (
    sourceId: string,
    targetId: string,
    relation: Relation,
    contextLabel?: ContextLabel,
    sourceHandle?: string | null,
    targetHandle?: string | null,
  ) => boolean;
  connectFromConnection: (connection: {
    source: string | null;
    target: string | null;
    sourceHandle?: string | null;
    targetHandle?: string | null;
  }) => boolean;
  clearConnectError: () => void;
  openPredict: () => void;
  answerPredict: (prediction: PredictionKey) => void;
};

export const useBlueprint = create<BlueprintState>((write, get) => {
  let gesture: {
    nodeId: string; epoch: number; before: GraphSnapshot; previous: WhatIf | null;
    history: GraphSnapshot[]; future: GraphSnapshot[]; dirty: boolean; saveState: SaveState;
  } | null = null;

  const session = new BranchSession(get, set, (confirming) => {
    const s = get();
    // An interrupted confirmation can itself have locked the original. Only
    // replay its identical command to fetch that receipt, never a fresh write.
    return !!s.whatIf || !!s.deletingBranchId || isPracticeOriginal(s) || (!confirming && protectedOriginal(s));
  }, () => !!gesture?.dirty);

  // Time out the *response*, not just what is currently rendered. A tab
  // hidden and shown while a request was in flight must stay cleared.
  let pasteGeneration = 0;
  let retrying: string | null = null;
  function clearPaste() {
    pasteGeneration++;
    retrying = null;
    if (get().pendingSource) set({pendingSource: null, sourceNotice: null});
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => { if (document.hidden) clearPaste(); });
    window.addEventListener("pagehide", clearPaste);
  }
  function visible(generation: number) {
    return generation === pasteGeneration && (typeof document === "undefined" || !document.hidden);
  }

  function canLeave(state: BlueprintState, epoch: number) {
    return epoch === session.epoch && !session.busy && !state.whatIf && !state.deletingBranchId &&
      !state.saveUnconfirmed && (!state.branchId || state.saveState === "saved");
  }

  async function settled(epoch: number) {
    try { await get().flushSave(); }
    catch { return false; }
    return canLeave(get(), epoch);
  }

  // Commit graph + confidence atomically, including edits from the v4 tools.
  function set(update: Partial<BlueprintState> | ((s: BlueprintState) => Partial<BlueprintState>)) {
    write((state) => {
      const patch = typeof update === "function" ? update(state) : update;
      if ("branchId" in patch) {
        gesture = null;
        if (patch.branchId && (patch.graphVersion ?? 1) < 3 && protectedOriginal(patch) && patch.nodes) {
          const board = { ...state, ...patch };
          const original = captureLayer(board);
          const recovery = restoreLayer({
            blueprintId: board.blueprintId!, branchId: patch.branchId, rev: board.rev,
            graphVersion: board.graphVersion,
          }, original);
          if (recovery) return { ...patch, ...recovery, history: [original] };
        }
      }
      if (state.studioMeta && patch.nodes && !("studioMeta" in patch)) {
        return { ...patch, ...reviseConfidence(state.nodes, patch.nodes, state.studioMeta) };
      }
      return patch;
    });
  }
  function changeControls(nodes: BoardNode[], before: GraphSnapshot, addHistory: boolean) {
    const state = get();
    const history = addHistory ? pushHistory(state.history, before) : state.history;
    const common = { history, future: [], lastEditKey: null, saveState: "unsaved" as const };
    session.clearTimer();
    if (state.branchId && protectedOriginal(state) && state.blueprintId) {
      const layer = state.whatIf ?? beginLayer({
        branchId: state.branchId, blueprintId: state.blueprintId, rev: state.rev, graphVersion: state.graphVersion,
      }, before);
      set({ ...common, ...previewLayer(layer, nodes) });
      return;
    }
    const requestedUnits = nodes.find((node) => node.data.family === "demand")?.data.requestedUnits;
    const edit = before.studioMeta ? reviseConfidence(before.nodes, nodes, before.studioMeta)
      : { nodes, studioMeta: null };
    set({ ...common, ...edit, requestedUnits: requestedUnits ?? before.requestedUnits });
  }

  function travel(direction: "undo" | "redo") {
    if (gesture) get().finishInlineEdit(gesture.nodeId);
    const state = get();
    const layer = state.whatIf;
    if (layer ? layer.status !== "preview" : readOnly(state)) return;
    const change = travelEdit(state, direction);
    if (!change) return;
    const { step, history, future } = change;
    if (layer) {
      set({ ...previewLayer(layer, step.nodes), history, future });
      return;
    }
    set({ ...step, history, future, selectedId: null, lastEditKey: null });
    clearSelectedEdge();
    const rescue = rescueSelection({
      prevNodes: state.nodes, prevEdges: state.edges,
      prevSelectedId: state.selectedId, prevSelectedEdgeId: null,
      removedIds: state.nodes.filter(n => !step.nodes.some(kept => kept.id === n.id)).map(n => n.id),
      nextNodes: step.nodes, nextEdges: step.edges,
    });
    if (rescue.requested && rescue.survivorId) set({ selectedId: rescue.survivorId });
    get().touch();
  }

  function adoptBranch(branch: Branch, studio: StudioInfo, branches = get().branches) {
    const graph = fromBoardPayload(branch.graph);
    session.reset(snapshot(graph.nodes, graph.edges, branch.graph.schema_version));
    try {
      localStorage.setItem(`axiom:branch:${branch.blueprint_id}`, branch.id);
    } catch {
      // A blocked or full local store cannot undo a committed deletion.
    }
    set({
      branches,
      connectError: null,
      ...studioSession(branch.graph.schema_version, studio),
      logs: [], drills: [],
      branchId: branch.id,
      branchName: branch.name,
      parentId: branch.parent_id,
      rev: branch.rev,
      nodes: graph.nodes,
      edges: graph.edges,
      requestedUnits: graph.requestedUnits,
      route: routeOf(graph.nodes),
      nextNodeNumber: nextNodeNumberFrom(graph.nodes),
      selectedId: null,
      saveState: "saved",
      saveError: null,
      predictOpen: false,
      prediction: null,
      predictCase: null,
      pack: packRefOf(graph.nodes),
    });
  }

  function commitPlanEdit(state: BlueprintState, plan: ReturnType<typeof previewPlan> | ReturnType<typeof previewVectorPlan>) {
    if (!plan.graph || !plan.spec || plan.graph.schema_version !== state.graphVersion) {
      set({ connectError: plan.issues[0]?.detail ?? "Check both decisions." });
      return false;
    }
    if (JSON.stringify(plan.graph) === snapshot(state.nodes, state.edges, state.graphVersion)) return true;
    // Keep measurements and selection while committing the inputs together.
    const cards = new Map(plan.graph.nodes.map(n => [n.id, n.data]));
    if (cards.size !== state.nodes.length || state.nodes.some(n => !cards.has(n.id))) return false;
    const nodes = state.nodes.map(n => cards.get(n.id) === n.data ? n : { ...n, data: cards.get(n.id)! });
    set({ ...recordEdit(state, undefined, Date.now()), nodes, connectError: null });
    get().touch();
    return true;
  }

  /** A successful fork cannot switch away from a newer draft or a different board. */
  async function forkAndSelect(parentId: string, input: Omit<Parameters<typeof api.forkBranch>[1], "child_id">) {
    const epoch = session.epoch;
    const { rev, blueprintId, branchId } = get();
    if (!blueprintId || !branchId) return null;
    const current = () => canLeave(get(), epoch) && get().rev === rev &&
      get().branchId === branchId && get().blueprintId === blueprintId;
    try {
      const child = await session.fork(parentId, input, current);
      if (!current()) return null;
      const studio = await bounded(api.readStudio(blueprintId, child.id, child.rev));
      if (!current()) return null;
      const branches = get().branches.filter(b => b.id !== child.id);
      adoptBranch(child, studio, [...branches, { id: child.id, name: child.name, parent_id: parentId, rev: 0 }]);
      await Promise.allSettled([get().refreshProjects(), get().refreshLogs(), get().refreshDrills()]);
      return get().branchId === child.id ? child.id : null;
    } catch (error) {
      if (current()) set({ connectError: message(error) });
      return null;
    }
  }

  return {
  title: "Shelf labels — one week",
  route: "individual",
  requestedUnits: 6,
  nodes: seedNodes,
  edges: seedEdges,
  ...studioSession(),
  selectedId: null,
  predictOpen: false,
  prediction: null,
  predictCase: null,
  connectError: null,
  nextNodeNumber: 1,
  focusMode: false,
  lens: "business",

  hydrated: false,
  blueprintId: null,
  branchId: null,
  rev: 0,
  saveState: "idle",
  saveError: null,
  pendingSource: null,
  sourceNotice: null,
  sources: [],
  logs: [],
  drills: [],
  privateLogCount: 0,
  branches: [],
  branchName: "Baseline",
  parentId: null,
  projects: [],
  pack: null,
  intent: null,
  intentRev: null,
  latestRun: null,

  refreshStudio: async () => {
    const { blueprintId, branchId, rev, nodes } = get();
    if (!blueprintId || !branchId) return;
    const epoch = session.epoch;
    const info = await api.readStudio(blueprintId, branchId, rev);
    if (epoch !== session.epoch || get().branchId !== branchId || get().rev !== rev) return;
    set({
      groundTruthBranchId: info.ground_truth_branch_id,
      practiceBranchId: info.practice_branch_id ?? null,
      // A response computed from disk must not promote unsaved edits to quotes.
      ...(get().saveState === "saved" && get().nodes === nodes ? { studioMeta: info.meta } : {}),
    });
  },

  // Leaving a stalled rehearsal never deletes a case, changes another tab's
  // active project or discards a pending write or local experiment.
  leavePractice: () => {
    const state = get();
    if (!state.hydrated || !state.blueprintId || !isPracticeOriginal(state) || state.parentId ||
        !canLeave(state, session.epoch) || gesture || state.pendingSource) return false;
    try {
      if (typeof localStorage !== "undefined" && localStorage.getItem("axiom:blueprint") === state.blueprintId) {
        localStorage.removeItem("axiom:blueprint");
      }
    } catch { /* A blocked storage API must not trap the current session. */ }
    session.reset();
    set({ ...emptyProjectState(), parentId: null, branchName: "Baseline", rev: 0, pack: null,
      sourceNotice: null, pendingSource: null, connectError: null, focusMode: false, nextNodeNumber: 1 });
    clearSelectedEdge();
    return true;
  },

  startStudio: async (input) => get().importStudio(JSON.stringify(studioTemplate(input))),

  startPrivateCase: async (input) => {
    // The command key stays with the editor. A timeout may hide a successful
    // transaction; retrying the exact payload must not duplicate the project.
    const epoch = session.epoch;
    const settledHere = () => canLeave(get(), epoch) && !get().pendingSource && !gesture;
    if (!await settled(epoch) || !settledHere()) throw new Error("Finish saving the current project first.");
    const created = await bounded(createPrivateCase(input));
    if (!settledHere() || !await get().openBlueprint(created.blueprint.id)) {
      throw new Error("The private case was saved. Open it from Projects.");
    }
    const current = get();
    if (current.blueprintId === created.blueprint.id && current.branchId === created.branch_id &&
        current.rev === created.rev && current.saveState === "saved" &&
        current.sources.some(s => s.id === created.source_id && s.sha256 === created.source_sha256 &&
          s.source_type === "case_record" && s.share_scope === "private") &&
        current.nodes.some(n => n.id === created.target_id && n.data.family === "process")) {
      current.select(created.target_id);
    }
  },

  importStudio: async (raw) => {
    const epoch = session.epoch;
    await get().flushSave();
    if (!canLeave(get(), epoch)) throw new Error("Resolve pending changes before importing.");
    const created = await api.importStudio(raw);
    // The server stores canonical handles and source references; never render
    // the submitted document, or retry a successful creation on a read failure.
    if (!canLeave(get(), epoch) || !await get().openBlueprint(created.blueprint.id)) {
      await get().refreshProjects();
      throw new Error("Imported successfully. Open the new case from the library.");
    }
  },

  applyQuickBar: (input) => {
    if (gesture) get().finishInlineEdit(gesture.nodeId);
    const state = get();
    editableControl(state);
    const nodes = editQuickBar(state.nodes, state.studioMeta, input);
    if (nodes.every((node, i) => node === state.nodes[i])) return;
    changeControls(nodes, captureLayer(state), true);
    get().touch();
  },

  beginInlineEdit: (nodeId) => {
    if (gesture?.nodeId === nodeId && gesture.epoch === session.epoch) return;
    if (gesture) get().finishInlineEdit(gesture.nodeId);
    const state = get();
    editableControl(state);
    gesture = {
      nodeId, epoch: session.epoch, before: captureLayer(state), previous: state.whatIf,
      history: state.history, future: state.future, dirty: false, saveState: state.saveState,
    };
  },

  applyInlineEdit: (nodeId, value) => {
    editableControl(get());
    // Native keyboard range changes may arrive without a pointerdown.
    get().beginInlineEdit(nodeId);
    const active = gesture!;
    const before = active.before;
    const nodes = editInline(before.nodes, before.edges, nodeId, value);
    if (nodes === before.nodes && !active.dirty) return;
    changeControls(nodes, before, !active.dirty);
    active.dirty = true;
  },

  finishInlineEdit: (nodeId) => {
    const active = gesture;
    if (!active || active.nodeId !== nodeId) return;
    if (active.dirty && active.epoch === session.epoch &&
        get().nodes.find((n) => n.id === nodeId)?.data === active.before.nodes.find((n) => n.id === nodeId)?.data) {
      get().cancelInlineEdit(nodeId);
      return;
    }
    gesture = null;
    if (active.dirty && active.epoch === session.epoch) get().touch();
  },

  cancelInlineEdit: (nodeId) => {
    const active = gesture;
    if (!active || active.nodeId !== nodeId) return;
    gesture = null;
    if (!active.dirty || active.epoch !== session.epoch) return;
    const layer = get().whatIf;
    if (layer && !active.previous) clearLayer(layer);
    const restored = active.previous ? previewLayer(active.previous, active.before.nodes) : null;
    set({
      ...active.before, history: active.history, future: active.future, lastEditKey: null,
      whatIf: null, saveState: active.saveState, ...restored,
    });
    if (!layer && (active.saveState === "unsaved" || active.saveState === "saving")) get().touch();
  },

  revertWhatIf: () => {
    const layer = get().whatIf;
    if (!layer || layer.status === "saving") return;
    gesture = null;
    clearLayer(layer);
    set({
      ...layer.original, whatIf: null, history: [], future: [], lastEditKey: null,
      saveState: "saved", saveError: null, connectError: null,
    });
  },

  saveWhatIf: async (name) => {
    if (gesture) get().finishInlineEdit(gesture.nodeId);
    const state = get(), layer = state.whatIf;
    if (!layer || !layer.modifiedNodeIds.length) throw new Error("Change an input before saving the variant.");
    if (layer.status === "saving") throw new Error("A save is already in progress.");
    if (layer.rev !== state.rev || layer.branchId !== state.branchId || layer.blueprintId !== state.blueprintId ||
        !protectedOriginal(state)) throw new Error("The original branch changed. Reopen the case.");
    const submittedName = layer.submittedName ?? (name?.trim() || "What-If " + state.branches.length);
    if (submittedName.length > 80) throw new Error("Use at most 80 characters for a variant name.");
    const pending = previewLayer({ ...layer, status: "saving", error: null, submittedName }, state.nodes);
    const epoch = session.epoch;
    const current = () => session.epoch === epoch && get().whatIf?.childId === layer.childId;
    set(pending);
    try {
      // One explicit transaction, never a PUT to the parent. Reuse the exact
      // child identity and payload across retries, including a tab reload.
      const request = {
        child_id: layer.childId, name: submittedName, base_rev: layer.rev,
        graph: toGraphPayload(pending.nodes, layer.original.edges, layer.graphVersion),
      };
      const child = await bounded(api.forkBranch(layer.branchId, request));
      if (!matchesFork(child, layer.blueprintId, layer.branchId, request))
        throw new Error("Variant response did not match the original.");
      const studio = await bounded(api.readStudio(layer.blueprintId, child.id, child.rev));
      if (!current()) return;
      const branches = get().branches.filter((branch) => branch.id !== child.id);
      adoptBranch(child, studio, [...branches, { id: child.id, rev: child.rev, name: child.name, parent_id: child.parent_id }]);
      clearLayer(layer);
      await Promise.allSettled([get().refreshProjects(), get().refreshLogs(), get().refreshDrills()]);
    } catch (error) {
      const reason = error instanceof ApiError && error.status < 500 ? error.message
        : "Could not confirm the save. A variant may already exist. Retry safely or check the branch list.";
      if (current()) set({ whatIf: { ...pending.whatIf, status: "error", error: reason } });
      throw new Error(reason);
    }
  },

  deleteCurrentBranch: async () => {
    const epoch = session.epoch;
    const { blueprintId, branchId, parentId } = get();
    if (!branchId || !blueprintId || !parentId || readOnly(get())) {
      throw new Error("Only an editable variant can be deleted.");
    }
    await get().flushSave();
    if (!canLeave(get(), epoch)) throw new Error("Resolve pending changes before deleting.");
    const { rev } = get();
    // Verify and fetch the fallback before sending the destructive request.
    const parent = await api.readBranch(parentId);
    const studio = await api.readStudio(blueprintId, parentId, parent.rev);
    if (!canLeave(get(), epoch) || get().rev !== rev || get().branchId !== branchId ||
        readOnly(get()) || parent.id !== parentId || parent.blueprint_id !== blueprintId) {
      throw new Error("The branch changed. Check the selection before deleting.");
    }
    set({ deletingBranchId: branchId });
    try {
      const result = await api.deleteBranch(branchId, rev);
      if (!result.deleted || result.parent_id !== parentId) throw new Error("Could not confirm deletion.");
      if (epoch !== session.epoch || get().branchId !== branchId) return;
      adoptBranch(parent, studio, get().branches.filter((b) => b.id !== branchId));
      await Promise.allSettled([get().refreshProjects(), get().refreshLogs(), get().refreshDrills()]);
    } finally {
      if (get().deletingBranchId === branchId) set({ deletingBranchId: null });
    }
  },

  hydrate: async () => {
    if (get().whatIf || get().branchId && !canLeave(get(), session.epoch)) return;
    try {
      const storedBlueprint =
        typeof localStorage !== "undefined"
          ? localStorage.getItem("axiom:blueprint")
          : null;
      if (storedBlueprint) {
        const opened = await get().openBlueprint(storedBlueprint);
        if (opened) return;
        if (typeof localStorage !== "undefined") {
          localStorage.removeItem("axiom:blueprint");
        }
      }
      const hydrationEpoch = session.epoch;
      const state = await api.state();
      if (hydrationEpoch !== session.epoch) return;
      if (!state.blueprint || !state.branch) {
        set({
          ...studioSession(),
          hydrated: true,
          blueprintId: null,
          branchId: null,
          intent: null,
          intentRev: null,
          latestRun: null,
          saveState: "idle",
        });
        return;
      }
      let branch = state.branch;
      rememberProject(state.blueprint.id);
      const storageKey = `axiom:branch:${state.blueprint.id}`;
      const stored =
        typeof localStorage !== "undefined" ? localStorage.getItem(storageKey) : null;
      if (stored && stored !== branch.id) {
        try {
          const candidate = await api.readBranch(stored);
          if (candidate.blueprint_id === state.blueprint.id) branch = candidate;
        } catch {
          // A deleted or unreadable branch falls back to the baseline.
        }
      }
      const studio = await api.readStudio(state.blueprint.id, branch.id, branch.rev);
      if (hydrationEpoch !== session.epoch) return;
      // /state falls back to the most recently created notebook, not the
      // user's last selection. A rehearsal is opt-in, including after Leave.
      // Explicit selections and tab-local What-If recovery use openBlueprint.
      if (studio.practice_branch_id) {
        set(emptyProjectState());
        await get().refreshProjects();
        return;
      }
      const graph = fromBoardPayload(branch.graph);
      session.reset(snapshot(graph.nodes, graph.edges, branch.graph.schema_version));
      set({
        ...studioSession(branch.graph.schema_version, studio),
        hydrated: true,
        blueprintId: state.blueprint.id,
        branchId: branch.id,
        rev: branch.rev,
        title: state.blueprint.title,
        nodes: graph.nodes,
        edges: graph.edges,
        requestedUnits: graph.requestedUnits,
        route: routeOf(graph.nodes),
        nextNodeNumber: nextNodeNumberFrom(graph.nodes),
        sources: state.sources,
        privateLogCount: state.private_logs,
        saveState: "saved",
        saveError: null,
        selectedId: null,
        predictOpen: false,
        prediction: null,
        branchName: branch.name,
        parentId: branch.parent_id,
        branches: [],
        pack: packRefOf(graph.nodes),
        intent: null,
        intentRev: null,
        latestRun: null,
        ...pendingStateFor(state.blueprint.id),
      });
      const detail = await api.readBlueprint(state.blueprint.id);
      if (state.blueprint.id !== get().blueprintId) return;
      set({ branches: detail.branches });
      await get().refreshIntent();
      await get().refreshLatestRun();
      await get().refreshLogs();
      await get().refreshDrills();
      await get().refreshProjects();
    } catch (error) {
      set({ hydrated: true, saveState: "error", saveError: message(error) });
    }
  },

  startSeed: async (kind = "shelf", word, intent) => {
    const seed = seedFor(kind);
    const trimmedWord = word?.trim() ?? "";
    // Handbook 723: three short synthetic source texts the learner can select,
    // so the rescue case does not have to be retyped.
    const synthetic =
      kind === "accounting"
        ? [
            "Of four packets, two were complete on first pass and three were accepted by cutoff.",
            "The reviewer checks job specifications before releasing a packet to the client.",
            "A signed schedule arrived after the first check; the packet waited for it.",
          ]
        : [];
    const title =
      kind === "blank"
        ? trimmedWord
          ? `${trimmedWord} — one week`
          : "One-word start"
        : seed.title;
    await get().createProject({
      seed,
      word: kind === "blank" ? trimmedWord : "",
      title,
      synthetic,
      // The mode comes from the start action, never from the form.
      intent:
        intent && {
          ...intent,
          start_mode: startModeOf(
            kind === "blank" ? { kind: "blank" } : { kind: "seed", seed: kind },
          ),
        },
    });
  },

  startPack: async (packId, intent) => {
    const seed = seedFromPack(packId);
    if (!seed) {
      set({ saveState: "error", saveError: "That case is not in this release of the catalog." });
      return;
    }
    await get().createProject({
      seed,
      word: "",
      title: seed.title,
      synthetic: [],
      intent: intent && { ...intent, start_mode: startModeOf({ kind: "pack" }) },
    });
  },

  startCustomCase: async ({ word, sourceTitle, text, shareScope, origin, author, url }, intent) => {
    const trimmed = word.trim();
    await get().createProject({
      seed: seedFor("blank"),
      word: trimmed,
      title: trimmed ? `${trimmed} — one week` : "One-word start",
      synthetic: [],
      // Company material defaults to private; the caller has to choose to share.
      source: {
        title: sourceTitle.trim() || "My source",
        text,
        shareScope,
        origin,
        author,
        url,
      },
      // A pasted source is the person's own material: never stored as "sample".
      intent: intent && { ...intent, start_mode: startModeOf({ kind: "source" }) },
    });
  },

  /**
   * One creation path for every start: the three original seeds, a catalog pack,
   * or a pasted source. The demand title keeps the person's own wording, and a
   * pasted source uses its own explicitly selected scope, private by default.
   */
  createProject: async ({ seed, word, title, synthetic, source, intent }) => {
    if (get().whatIf) throw new Error(PREVIEW_ONLY);
    const epoch = session.epoch;
    const generation = pasteGeneration;
    if (!await settled(epoch) || (source && !visible(generation))) return;
    // A refused save on an open board blocks a new start; a failed first
    // creation (offline, server down) must not, or the retry would do nothing.
    if (get().blueprintId && (get().saveState === "conflict" || get().saveState === "error")) {
      return;
    }
    const seedGraphNodes =
      seed.pack || !word
        ? seed.nodes
        : seed.nodes.map((node) =>
            node.data.family === "demand"
              ? {
                  ...node,
                  data: { ...node.data, title: word, subtitle: "starting hypothesis" },
                }
              : node,
          );
    const payload = toGraphPayload(seedGraphNodes, seed.edges);
    const demand = seedGraphNodes.find((node) => node.data.family === "demand");
    try {
      // UX-01: a complete intent travels with the creation call, in the same
      // transaction. An incomplete form starts anyway; the board then says so.
      const created = await api.createBlueprint({
        title,
        mode: seed.mode,
        graph: payload,
        ...(intent ? { intent } : {}),
      });
      if (!canLeave(get(), epoch)) {
        await get().refreshProjects();
        return;
      }
      session.reset(JSON.stringify(payload));
      rememberProject(created.blueprint.id);
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(`axiom:branch:${created.blueprint.id}`, created.branch_id);
        localStorage.setItem("axiom:blueprint", created.blueprint.id);
      }
      set({
        ...studioSession(payload.schema_version),
        hydrated: true,
        blueprintId: created.blueprint.id,
        branchId: created.branch_id,
        rev: created.rev,
        title: created.blueprint.title,
        nodes: seedGraphNodes,
        edges: seed.edges,
        requestedUnits:
          typeof demand?.data.requestedUnits === "number" ? demand.data.requestedUnits : 0,
        route: routeOf(seedGraphNodes),
        nextNodeNumber: nextNodeNumberFrom(seedGraphNodes),
        selectedId: null,
        predictOpen: false,
        prediction: null,
        predictCase: null,
        connectError: null,
        focusMode: false,
        sources: [],
        logs: [],
        drills: [],
        privateLogCount: 0,
        pack: seed.pack ?? null,
        branches: [
          { id: created.branch_id, name: "Baseline", parent_id: null, rev: created.rev },
        ],
        branchName: "Baseline",
        parentId: null,
        intent: null,
        intentRev: null,
        latestRun: null,
        pendingSource: null,
        sourceNotice: null,
        saveState: "saved",
        saveError: null,
      });
      const opened = session.epoch;
      const here = () => opened === session.epoch && get().blueprintId === created.blueprint.id &&
        get().branchId === created.branch_id && get().rev === created.rev && (!source || visible(generation));
      if (!here()) return;
      if (intent) {
        // The creation response carries no intent, so the stored row is read
        // back: the server, not this render, is the authority on what was saved.
        try {
          const stored = await api.readIntent(created.blueprint.id);
          if (!here()) return;
          set({ intent: stored.intent, intentRev: stored.rev });
        } catch {
          if (!here()) return;
          // A read that failed still leaves the declaration this call sent.
          set({
            intent: {
              ...intent,
              created_at: "",
              updated_at: "",
              seen_branch_id: null,
              seen_rev: null,
              seen_run_id: null,
              seen_at: null,
            },
            intentRev: 0,
          });
        }
      }
      void get().refreshProjects();
      for (const [index, body] of synthetic.entries()) {
        try {
          await api.addSource(created.blueprint.id, {
            title: `Synthetic packet note ${index + 1}`,
            text: body,
            source_type: "synthetic",
            share_scope: "shareable",
          });
        } catch {
          // The seed remains usable even if a test environment blocks writes.
        }
      }
      if (source) {
        // Handbook M1.4: a pasted company record is private unless its author
        // chooses otherwise, the limit is disclosed rather than silent, and a
        // failed write keeps the text here so the project is recoverable.
        const limit = 200_000;
        if (!here()) return;
        const chars = Array.from(source.text);
        const text = chars.slice(0, limit).join("");
        const truncated = chars.length > limit;
        const pending: PendingSource = {
          blueprintId: created.blueprint.id,
          branchId: created.branch_id,
          baseRev: created.rev,
          ...newSourceIdentity(),
          title: Array.from(source.title).slice(0, 200).join(""),
          text,
          shareScope: source.shareScope ?? "private",
          sourceType: source.origin === "public" ? "public_document" : "pasted",
          author:
            source.origin === "public" && source.author?.trim()
              ? source.author.trim().slice(0, 120)
              : null,
          url:
            source.origin === "public" && source.url?.trim()
              ? source.url.trim().slice(0, 2000)
              : null,
          truncated,
        };
        try {
          await writePendingSource(pending);
          if (!here()) return;
          await linkIntentToSource(pending.blueprintId, pending.sourceId, here);
          if (!here()) return;
          if (truncated) {
            set({
              sourceNotice:
                "The source was longer than 200,000 characters; the stored version keeps the first 200,000 and says so here.",
            });
          }
        } catch (error) {
          if (!here()) return;
          if (pasteDenied(error)) set({ pendingSource: null, sourceNotice: PASTE_CHANGED });
          else set({ pendingSource: Object.freeze(pending), sourceNotice: PENDING_SOURCE_NOTICE });
          return;
        }
      }
      if (synthetic.length > 0 || source) await get().refreshSources();
    } catch (error) {
      // A refused creation did not fail a PUT on the open project. Leave
      // that branch's save badge, its draft and any concurrent conflict alone.
      const current = get();
      if (!canLeave(current, epoch) || (source && !visible(generation))) return;
      const saveError = typeof navigator !== "undefined" && navigator.onLine === false
        ? "You are offline. Nothing was saved. Retry here before hiding or reloading this tab."
        : source ? "Project creation was not confirmed. Check your projects before retrying." : message(error);
      set(current.branchId ? { saveError, connectError: saveError } : { saveState: "error", saveError });
    }
  },

  refreshProjects: async () => {
    try {
      const response = await api.listBlueprints();
      const recents = readRecents();
      set({
        projects: [...response.items].sort(
          (left, right) => (recents[right.id] ?? 0) - (recents[left.id] ?? 0),
        ),
      });
    } catch {
      // A project list failure must not block the working blueprint.
    }
  },

  renameProject: async (id, title) => {
    if (get().whatIf) return false;
    try {
      await api.renameBlueprint(id, title.trim());
      await get().refreshProjects();
      if (get().blueprintId === id) set({ title: title.trim() });
      return true;
    } catch {
      return false;
    }
  },

  deleteProject: async (id) => {
    if (get().whatIf || (get().blueprintId === id && !await settled(session.epoch))) return false;
    try {
      await api.deleteBlueprint(id);
      if (typeof localStorage !== "undefined") {
        const recents = readRecents();
        delete recents[id];
        localStorage.setItem(RECENTS_KEY, JSON.stringify(recents));
        localStorage.removeItem(`axiom:branch:${id}`);
        if (localStorage.getItem("axiom:blueprint") === id) {
          localStorage.removeItem("axiom:blueprint");
        }
      }
      await get().refreshProjects();
      if (get().blueprintId === id) {
        session.reset();
        set(emptyProjectState());
      }
      return true;
    } catch {
      return false;
    }
  },

  openBlueprint: async (id) => {
    if (get().whatIf) return false;
    const epoch = session.epoch;
    if (!await settled(epoch)) return false;
    try {
      const detail = await api.readBlueprint(id);
      const baseline =
        detail.branches.find((branch) => branch.parent_id === null) ?? detail.branches[0];
      if (!baseline) return false;
      let branch = await api.readBranch(baseline.id);
      const storedBranch =
        typeof localStorage !== "undefined"
          ? localStorage.getItem(`axiom:branch:${id}`)
          : null;
      if (storedBranch && storedBranch !== baseline.id) {
        try {
          const candidate = await api.readBranch(storedBranch);
          if (candidate.blueprint_id === id) branch = candidate;
        } catch {
          // The saved child was deleted; fall back to the baseline.
        }
      }
      if (branch.blueprint_id !== id) throw new Error("Branch belongs to a different project.");
      const studio = await api.readStudio(id, branch.id, branch.rev);
      if (!canLeave(get(), epoch)) return false;
      const graph = fromBoardPayload(branch.graph);
      session.reset(snapshot(graph.nodes, graph.edges, branch.graph.schema_version));
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("axiom:blueprint", id);
        rememberProject(id);
        localStorage.setItem(`axiom:branch:${id}`, branch.id);
      }
      set({
        ...studioSession(branch.graph.schema_version, studio),
        hydrated: true,
        blueprintId: id,
        branchId: branch.id,
        rev: branch.rev,
        title: detail.blueprint.title,
        nodes: graph.nodes,
        edges: graph.edges,
        requestedUnits: graph.requestedUnits,
        route: routeOf(graph.nodes),
        nextNodeNumber: nextNodeNumberFrom(graph.nodes),
        sources: detail.sources,
        logs: [], drills: [],
        branches: detail.branches,
        privateLogCount: detail.private_logs,
        branchName: branch.name,
        parentId: branch.parent_id,
        saveState: "saved",
        saveError: null,
        selectedId: null,
        predictOpen: false,
        prediction: null,
        predictCase: null,
        connectError: null,
        pack: packRefOf(graph.nodes),
        intent: null,
        intentRev: null,
        latestRun: null,
        ...pendingStateFor(id),
      });
      await get().refreshIntent();
      await get().refreshLatestRun();
      await get().refreshLogs();
      await get().refreshDrills();
      await get().refreshProjects();
      return true;
    } catch (error) {
      if (get().blueprintId && get().blueprintId !== id) return false;
      set({ hydrated: true, saveState: "error", saveError: message(error) });
      return false;
    }
  },

  refreshIntent: async () => {
    const confirm=beginIntentRead(get());
    const blueprintId = get().blueprintId;
    if (!blueprintId) {
      set({ intent: null, intentRev: null });
      return;
    }
    try {
      const stored = await api.readIntent(blueprintId);
      if (get().blueprintId !== blueprintId) return;
      confirm(stored.intent,stored.rev);
      set({ intent: stored.intent, intentRev: stored.rev });
    } catch {
      // A failed read keeps what the board already shows; a save is authority.
    }
  },

  saveIntent: async (fields, baseRev) => {
    if (get().whatIf) return { ok: false, message: PREVIEW_ONLY };
    const blueprintId = get().blueprintId;
    if (!blueprintId) {
      return { ok: false, message: "Open a case before saving an intent." };
    }
    try {
      const stored = await api.saveIntent(blueprintId, { ...fields, base_rev: baseRev });
      set({ intent: stored.intent, intentRev: stored.rev });
      return { ok: true, message: "Saved at revision " + stored.rev + "." };
    } catch (error) {
      if (error instanceof ApiError && error.code === "intent_conflict") {
        // The caller read a revision the server has moved past. Show it and
        // offer a reload; never write over the newer declaration.
        const details = error.body.details as { current?: number | null } | undefined;
        return {
          ok: false,
          conflict: true,
          current: details?.current ?? null,
          message: error.message,
        };
      }
      return { ok: false, message: message(error) };
    }
  },

  markIntentSeen: async () => {
    if (get().whatIf) return false;
    const { blueprintId, branchId, rev, latestRun } = get();
    if (!blueprintId || !branchId) return false;
    try {
      const stored = await api.markIntentSeen(blueprintId, {
        branch_id: branchId,
        rev,
        run_id: latestRun?.id ?? null,
      });
      set({ intent: stored.intent, intentRev: stored.rev });
      return true;
    } catch {
      return false;
    }
  },

  refreshLatestRun: async () => {
    const blueprintId = get().blueprintId;
    if (!blueprintId) {
      set({ latestRun: null });
      return;
    }
    try {
      const runs = await api.listDecisionRuns(blueprintId);
      if (get().blueprintId !== blueprintId) return;
      set({ latestRun: runs.items[0] ?? null });
    } catch {
      // No frozen run is knowable from a failed read; the banner stays quiet.
    }
  },

  refreshBranches: async () => {
    const blueprintId = get().blueprintId;
    if (!blueprintId) return;
    const detail = await api.readBlueprint(blueprintId);
    if (get().blueprintId !== blueprintId) return;
    set({ branches: detail.branches });
  },

  switchBranch: async (id) => {
    if (get().whatIf) return;
    const epoch = session.epoch;
    if (!await settled(epoch)) return;
    const branch = await api.readBranch(id);
    if (branch.id !== id || branch.blueprint_id !== get().blueprintId) return;
    const studio = await api.readStudio(branch.blueprint_id, branch.id, branch.rev);
    if (!canLeave(get(), epoch)) return;
    adoptBranch(branch, studio);
    await get().refreshLogs();
    await get().refreshDrills();
  },

  // A plan is always an explicit child, never an opportunistic PUT or a
  // silent schema change on the board that supplied the classifications.
  upgradePlan: async ({ branchId, baseRev, name, settings }) => {
    const state = get();
    if (!branchId || state.branchId !== branchId || state.rev !== baseRev || state.graphVersion !== 2 ||
        !canLeave(state, session.epoch) || gesture || !name.trim() || name.trim().length > 80) return null;
    const plan = previewPlan(state.nodes, state.edges, state.requestedUnits, 2, settings);
    if (!plan.graph || !plan.spec) {
      set({ connectError: plan.issues[0]?.detail ?? "Check both decisions." });
      return null;
    }
    return forkAndSelect(branchId, { name: name.trim(), base_rev: baseRev,
      upgrade: "routed-week/2", graph: plan.graph });
  },

  updatePlan: ({ branchId, baseRev, settings }) => {
    const state = get();
    if (!branchId || state.branchId !== branchId || state.rev !== baseRev || state.graphVersion !== 3 ||
        !canLeave(state, session.epoch) || readOnly(state) || gesture) return false;
    return commitPlanEdit(state, previewPlan(state.nodes, state.edges, state.requestedUnits, 3, settings));
  },

  upgradeVectorPlan: async ({ branchId, baseRev, name, settings }) => {
    const state = get();
    if (!branchId || state.branchId !== branchId || state.rev !== baseRev || state.graphVersion !== 3 ||
        !canLeave(state, session.epoch) || gesture || !name.trim() || name.trim().length > 80) return null;
    const plan = previewVectorPlan(state.nodes, state.edges, state.requestedUnits, 3, settings);
    if (!plan.graph || !plan.spec) {
      set({ connectError: plan.issues[0]?.detail ?? "Check joint work and retries." });
      return null;
    }
    return forkAndSelect(branchId, { name: name.trim(), base_rev: baseRev,
      upgrade: "routed-week/3", graph: plan.graph });
  },

  updateVectorPlan: ({ branchId, baseRev, settings }) => {
    const state = get();
    if (!branchId || state.branchId !== branchId || state.rev !== baseRev || state.graphVersion !== 4 ||
        !canLeave(state, session.epoch) || readOnly(state) || gesture) return false;
    return commitPlanEdit(state, previewVectorPlan(state.nodes, state.edges, state.requestedUnits, 4, settings));
  },

  // Rebuild the hypothesis against the confirmed parent, never a caller's
  // graph. The existing fork session carries the exact request through retry.
  forkPlan: async ({ branchId, baseRev, name, settings }) => {
    const state = get();
    const version = state.graphVersion;
    if (!branchId || state.branchId !== branchId || state.rev !== baseRev || (version !== 3 && version !== 4) ||
        !canLeave(state, session.epoch) || gesture || !name.trim() || name.trim().length > 80 ||
        (version === 4) !== ("retryEvents" in settings)) return null;
    const plan = "retryEvents" in settings
      ? previewVectorPlan(state.nodes, state.edges, state.requestedUnits, version, settings)
      : previewPlan(state.nodes, state.edges, state.requestedUnits, version, settings);
    if (!plan.graph || !plan.spec || plan.graph.schema_version !== version) {
      set({ connectError: plan.issues[0]?.detail ?? "Check the proposed plan." });
      return null;
    }
    return forkAndSelect(branchId, { name: name.trim(), base_rev: baseRev, graph: plan.graph });
  },

  forkCurrent: async (name) => {
    if (get().whatIf) return null;
    const epoch = session.epoch;
    if (!await settled(epoch)) return null;
    const state = get();
    if (!state.branchId || !canLeave(state, epoch)) return null;
    return forkAndSelect(state.branchId, {
      name, base_rev: state.rev,
      // A protected baseline must come directly from storage, never the UI.
      ...(readOnly(state) ? {} : { graph: toGraphPayload(state.nodes, state.edges, state.graphVersion) }),
    });
  },

  forkFrom: async (branchId, name) => {
    if (get().whatIf) return null;
    const epoch = session.epoch;
    if (!await settled(epoch)) return null;
    // Fork only what the user saw. A stale branch list must get a conflict,
    // not silently bind the fork to someone else's newer revision.
    const shown = get();
    const baseRev = shown.branchId === branchId ? shown.rev : shown.branches.find(b => b.id === branchId)?.rev;
    if (baseRev === undefined) return null;
    return forkAndSelect(branchId, { name, base_rev: baseRev });
  },

  /** Rebuild the selected hypothesis against the saved parent. Never trust a
   * UI verdict or graph, and never guess which child an interrupted POST made.
   * A retry reuses the caller's child ID and must match the same transaction. */
  acceptGhost: async ({ branchId, baseRev, childId, name, input }) => {
    const state = get();
    const { blueprintId, graphVersion } = state;
    const epoch = session.epoch;
    if (!blueprintId || !branchId || state.branchId !== branchId || state.rev !== baseRev ||
        state.graphVersion >= 3 || !canLeave(state, epoch) || !childId || childId === branchId || !name.trim() || gesture) return null;
    const board = projectProbe(state.nodes, state.edges, state.requestedUnits);
    const synthesis = { ...input };
    const ghost = previewGhost(board, synthesis);
    if (!ghost || ghost.guard === "regression" || ghost.tax?.status === "negative") return null;
    const parent = snapshot(state.nodes, state.edges, graphVersion);
    const current = () => canLeave(get(), epoch) && get().branchId === branchId &&
      get().blueprintId === blueprintId && get().rev === baseRev && !gesture &&
      snapshot(get().nodes, get().edges, get().graphVersion) === parent;
    try {
      const request = {
        child_id: childId, name, base_rev: baseRev, synthesis,
        graph: toGraphPayload(ghost.preview.nodes, ghost.preview.edges, graphVersion),
      };
      const child = await bounded(api.forkBranch(branchId, request));
      if (!current() || !matchesFork(child, blueprintId, branchId, request)) return null;
      const [receipt, studio] = await bounded(Promise.all([
        api.readSynthesis(childId, 0), api.readStudio(blueprintId, childId, 0),
      ]));
      if (!current() || receipt.stale || receipt.branch_id !== childId || receipt.base_rev !== 0 ||
          receipt.parent_id !== branchId || receipt.parent_rev !== baseRev ||
          stableStringify(receipt.synthesis) !== stableStringify(synthesis)) return null;
      const branches = get().branches.filter((b) => b.id !== childId);
      adoptBranch(child, studio, [...branches, { id: childId, name: child.name, parent_id: branchId, rev: 0 }]);
      await Promise.allSettled([get().refreshProjects(), get().refreshLogs(), get().refreshDrills()]);
      return get().branchId === childId ? childId : null;
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) return null;
      throw new Error("Could not confirm this variant. Retry with the same proposal or check the branch list.");
    }
  },

  /** Transactional candidate fork at a captured revision. No edits or saves to the parent. */
  forkPrepared: async (input) => {
    const state = get();
    if (state.graphVersion >= 3 || !state.branchId || !canLeave(state, session.epoch) || input.baseRev !== state.rev) return null;
    return forkAndSelect(state.branchId, {
      name: input.name, base_rev: input.baseRev,
      graph: toGraphPayload(input.nodes, input.edges, state.graphVersion),
    });
  },

  touch: () => session.touch(),
  saveNow: () => session.save(),

  flushSave: async () => {
    if (get().whatIf) throw new Error(PREVIEW_ONLY);
    if (gesture) get().finishInlineEdit(gesture.nodeId);
    await session.flush();
    if (get().whatIf) throw new Error(PREVIEW_ONLY);
  },

  retrySave: (mode) => session.save(mode ?? "retry"),

  reloadSaved: async () => {
    const state = get();
    if (state.whatIf || state.deletingBranchId || !state.branchId || session.busy || gesture) return;
    const epoch = session.epoch;
    const draft = snapshot(state.nodes, state.edges, state.graphVersion);
    const current = () => epoch === session.epoch && get().branchId === state.branchId &&
      get().blueprintId === state.blueprintId && get().rev === state.rev && !session.busy && !gesture &&
      !get().whatIf && !get().deletingBranchId && snapshot(get().nodes, get().edges, get().graphVersion) === draft;
    const prevEdgeId = useWorkspace.getState().selectedEdgeId;
    try {
      const branch = await bounded(api.readBranch(state.branchId));
      if (!current()) return;
      if (branch.id !== state.branchId || branch.blueprint_id !== state.blueprintId ||
        !Number.isSafeInteger(branch.rev) || branch.rev < Math.max(state.rev, state.conflictRev ?? 0))
        throw new Error("The saved branch could not be confirmed. Your draft was kept.");
      const studio = state.studioMeta || state.groundTruthBranchId || state.practiceBranchId || branch.graph.schema_version >= 2
        ? await bounded(api.readStudio(branch.blueprint_id, branch.id, branch.rev)) : undefined;
      if (!current()) return;
      const graph = fromBoardPayload(branch.graph);
      session.reset(snapshot(graph.nodes, graph.edges, branch.graph.schema_version));
      set({
        ...studioSession(branch.graph.schema_version, studio),
        rev: branch.rev,
        nodes: graph.nodes,
        edges: graph.edges,
        requestedUnits: graph.requestedUnits,
        route: routeOf(graph.nodes),
        nextNodeNumber: nextNodeNumberFrom(graph.nodes),
        saveState: "saved",
        saveError: null,
        selectedId: null,
      });
      clearSelectedEdge();
      // UX-02: a refresh that drops the selected object owes the same rescue as a
      // delete, with wording that says the saved graph no longer has it.
      const removed = state.nodes
        .filter((node) => !graph.nodes.some((kept) => kept.id === node.id))
        .map((node) => node.id);
      const rescue = rescueSelection({
        prevNodes: state.nodes,
        prevEdges: state.edges,
        prevSelectedId: state.selectedId,
        prevSelectedEdgeId: prevEdgeId,
        removedIds: removed,
        nextNodes: graph.nodes,
        nextEdges: graph.edges,
        cause: "refresh",
      });
      if (rescue.requested && rescue.survivorId) set({ selectedId: rescue.survivorId });
    } catch (error) {
      if (current()) set({ saveState: state.saveState === "conflict" ? "conflict" : "error", saveError: message(error) });
    }
  },

  refreshSources: async () => {
    invalidateStudy(get());
    const blueprintId = get().blueprintId;
    if (!blueprintId) return [];
    const response = await api.listSources(blueprintId);
    if (get().blueprintId !== blueprintId) return [];
    set({ sources: response.items });
    return response.items;
  },

  refreshLogs: async () => {
    const state = get();
    if (!state.branchId) return [];
    const confirm=beginLogRead(state);
    let empty=false;
    const response = await api.listLogs(state.branchId);
    let privateLogCount = state.privateLogCount;
    if (state.blueprintId) {
      try {
        const detail = await api.readBlueprint(state.blueprintId);
        privateLogCount = detail.private_logs;
        empty=detail.blueprint.id===state.blueprintId && !detail.sources.length && privateLogCount===0 &&
          detail.branches.some(b=>b.id===state.branchId && b.rev===state.rev && b.parent_id===state.parentId);
      } catch {
        // Keep the last known count if the detail read fails.
      }
    }
    if (get().branchId !== state.branchId) return [];
    set({ logs: response.items, privateLogCount });
    confirm(get(),empty && get().logs===response.items);
    return response.items;
  },

  refreshDrills: async () => {
    const branchId = get().branchId;
    if (!branchId) return;
    const response = await api.listDrills(branchId);
    if (get().branchId !== branchId) return;
    set({ drills: response.items });
  },

  addDrill: async (input) => {
    await get().saveNow();
    const state = get();
    if (state.whatIf) throw new Error(PREVIEW_ONLY);
    if (!state.branchId) throw new Error("Start a blueprint before practicing.");
    const attempt = await api.addDrill(state.branchId, { ...input, base_rev: state.rev });
    await get().refreshDrills();
    return attempt;
  },

  retryPendingSource: async () => {
    const pending = get().pendingSource;
    if (!pending || retrying === pending.sourceId) return false;
    const generation = pasteGeneration;
    const epoch = session.epoch;
    const here = () => visible(generation) && epoch === session.epoch && get().pendingSource === pending &&
      get().blueprintId === pending.blueprintId && get().branchId === pending.branchId &&
      get().rev === pending.baseRev && !get().whatIf;
    if (!here()) return false;
    retrying = pending.sourceId;
    try {
      await writePendingSource(pending);
      if (!here()) return false;
      await linkIntentToSource(pending.blueprintId, pending.sourceId, here);
      if (!here()) return false;
      // A failed list refresh does not undo a confirmed source write.
      await get().refreshSources().catch(() => []);
      if (!here()) return false;
      set({
        pendingSource: null,
        sourceNotice: pending.truncated
          ? "Source saved (truncated to 200,000 characters)."
          : "Source saved.",
      });
      return true;
    } catch (error) {
      if (!here()) return false;
      if (pasteDenied(error)) set({pendingSource: null, sourceNotice: PASTE_CHANGED});
      else set({sourceNotice: "The source still could not be saved. Retry here before hiding or reloading this tab."});
      return false;
    } finally {
      if (retrying === pending.sourceId) retrying = null;
    }
  },

  dismissSourceNotice: () => set({ sourceNotice: null }),

  addSource: async (input) => {
    if (get().whatIf) throw new Error(PREVIEW_ONLY);
    const blueprintId = get().blueprintId;
    if (!blueprintId) throw new Error("Start a blueprint before adding a source.");
    const source = await api.addSource(blueprintId, input);
    await get().refreshSources();
    return source;
  },

  addLog: async (input) => {
    await get().saveNow();
    const state = get();
    if (state.whatIf) throw new Error(PREVIEW_ONLY);
    if (!state.branchId) throw new Error("Start a blueprint before adding a log.");
    const log = await api.addLog(state.branchId, { ...input, base_rev: state.rev });
    await get().refreshLogs();
    return log;
  },

  /**
   * Applying an observation is a second, explicit act. It carries the unit's
   * canonical value *and* the lineage of the field it wrote: an export can then
   * tell which observation produced a number, and withhold it when that record
   * is private or gone. An unresolved dimension writes nothing.
   */
  applyLogInput: (log) => {
    if (readOnly(get())) return;
    if (!isQuantity(log.input_key)) return;
    const node = get().nodes.find((candidate) => candidate.id === log.node_id);
    if (!node) return;
    const currency =
      get().nodes.find((candidate) => candidate.data.family === "economics")?.data.currency ===
      "USD"
        ? "USD"
        : "CAD";
    const conversion = convertQuantity({
      key: log.input_key,
      text: log.value_text,
      unit: log.unit,
      currency,
    });
    if (conversion.status !== "ok") return;
    const value = conversion.value;
    const patch: Partial<CardData> = {};
    if (log.input_key === "activeSeconds") patch.activeSeconds = value;
    else if (log.input_key === "setupSeconds") patch.setupSeconds = value;
    else if (log.input_key === "availableSeconds") patch.availableSeconds = value;
    else if (log.input_key === "unitPriceCents") patch.unitPriceCents = value;
    else if (log.input_key === "fixedWeeklyCents") patch.fixedWeeklyCents = value;
    else if (log.input_key === "elapsedDays") patch.elapsedDays = value;
    else if (log.input_key === "requestedUnits") {
      patch.requestedUnits = value;
      set({ requestedUnits: value });
    } else return;
    patch.fieldMeta = {
      ...(node.data.fieldMeta ?? {}),
      [log.input_key]: { unit: conversion.canonical, claimId: log.id },
    };
    patch.provenance = {
      ...(node.data.provenance ?? {}),
      [log.input_key]: "observed",
    };
    get().updateNodeData(log.node_id, patch);
  },

  setRequestedUnits: (units) => {
    if (readOnly(get())) return;
    get().record("units");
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
    if (readOnly(get())) return;
    const state = get();
    if (state.route === route) return;
    const firstProcess = state.nodes.find((node) => node.data.family === "process");
    const demand = state.nodes.find((node) => node.data.family === "demand");
    if (firstProcess) {
      const preset = ROUTE_PRESETS[state.route];
      const edited = Object.entries(preset).some(
        ([key, value]) => firstProcess.data[key] !== value,
      );
      const promiseEdited =
        demand?.data.promisedDays !== ROUTE_PROMISE[state.route];
      if (
        (edited || promiseEdited) &&
        typeof window !== "undefined" &&
        !window.confirm(
          "Switching the route applies its preset and replaces the edited title, timing, batch, materials, setup fee and service promise on this branch. Keep the edit as a separate fork if you need both. Continue?",
        )
      ) {
        return;
      }
    }
    get().record();
    set((state) => {
      // By family, not by the seed's literal ids: a renamed or hydrated card
      // must still be the route the toggle changes.
      const firstProcess = state.nodes.find((node) => node.data.family === "process");
      return {
        route,
        nodes: state.nodes.map((node) => {
          if (node.data.family === "demand") {
            return { ...node, data: { ...node.data, promisedDays: ROUTE_PROMISE[route] } };
          }
          if (firstProcess && node.id === firstProcess.id) {
            return { ...node, data: { ...node.data, ...ROUTE_PRESETS[route] } };
          }
          return node;
        }),
      };
    });
    get().touch();
  },

  select: (id) => {
    set({ selectedId: id });
    clearSelectedEdge();
  },
  selectEdge: (id) => {
    if (id !== null && !get().edges.some((edge) => edge.id === id)) return;
    if (id !== null) set({ selectedId: null });
    useWorkspace.getState().setSelectedEdge(id);
  },
  setLens: (lens) => set({ lens }),
  toggleFocus: () => set((state) => ({ focusMode: !state.focusMode })),

  onNodesChange: (changes) => {
    if (readOnly(get())) {
      changes = changes.filter((change) => change.type === "dimensions" || change.type === "select");
      if (!changes.length) return;
    }
    // React Flow has no delete key here (deleteKeyCode is null), so a removal
    // change has no producer; deletes go through deleteNode, which owns the rescue.
    if (changes.some((change) => ["remove", "add", "replace"].includes(change.type))) {
      get().record();
    }
    set((state) => ({ nodes: applyNodeChanges<BoardNode>(changes, state.nodes) }));
    if (changes.some((change) => ["position", "remove", "add", "replace"].includes(change.type))) {
      get().touch();
    }
  },

  onEdgesChange: (changes) => {
    if (readOnly(get())) changes = changes.filter((change) => change.type === "select");
    // Selection is workspace state, not graph state: a click or Enter on a
    // focused wire arrives here as a select change. It selects the wire for the
    // inspector and never touches the saved edges. No remove change has a
    // producer (deleteKeyCode is null); deleteEdge owns that path.
    for (const change of changes) {
      if (change.type === "select") {
        const current = useWorkspace.getState().selectedEdgeId;
        if (change.selected) get().selectEdge(change.id);
        else if (current === change.id) clearSelectedEdge();
      }
    }
    changes = changes.filter((change) => change.type !== "select");
    if (changes.length === 0) return;
    if (changes.some((change) => ["remove", "add", "replace"].includes(change.type))) {
      get().record();
    }
    set((state) => ({ edges: applyEdgeChanges<BoardEdge>(changes, state.edges) }));
    if (changes.some((change) => ["remove", "add", "replace"].includes(change.type))) {
      get().touch();
    }
  },

  record: (key) => {
    if (!readOnly(get())) set(recordEdit(get(), key, Date.now()));
  },
  undo: () => travel("undo"),
  redo: () => travel("redo"),

  updateNodeData: (id, patch, options) => {
    if (readOnly(get())) return;
    get().record(`node:${id}:${Object.keys(patch).sort().join(",")}`);
    const syncedUnits =
      typeof options?.syncRequestedUnits === "number"
        ? Math.max(0, Math.min(10_000, Math.trunc(options.syncRequestedUnits) || 0))
        : null;
    set((state) => ({
      ...(syncedUnits !== null ? { requestedUnits: syncedUnits } : {}),
      nodes: state.nodes.map((node) => {
        if (node.id === id) {
          return { ...node, data: { ...node.data, ...patch } };
        }
        if (syncedUnits !== null && node.data.family === "demand") {
          return { ...node, data: { ...node.data, requestedUnits: syncedUnits } };
        }
        return node;
      }),
    }));
    get().touch();
  },

  nudgeNode: (id, dx, dy) => {
    if (readOnly(get())) return;
    const node = get().nodes.find((candidate) => candidate.id === id);
    if (!node) return;
    // No edit key: two nudges a moment apart are two moves to undo, unlike the
    // hundreds of position changes a drag reports.
    get().record();
    set((state) => ({
      nodes: state.nodes.map((candidate) =>
        candidate.id === id
          ? {
              ...candidate,
              position: { x: candidate.position.x + dx, y: candidate.position.y + dy },
            }
          : candidate,
      ),
    }));
    get().touch();
  },

  applyGraph: (graph) => {
    if (readOnly(get())) return;
    get().record();
    set({
      nodes: graph.nodes,
      edges: graph.edges,
      nextNodeNumber: graph.nextNodeNumber,
      selectedId: null,
      connectError: null,
    });
    clearSelectedEdge();
    get().touch();
  },

  addEvidence: (input) => {
    const current = get();
    const source = current.sources.find(s => s.id === input.sourceId);
    if (readOnly(current) || current.saveState !== "saved" || current.saveUnconfirmed ||
        current.graphVersion > 2 || current.deletingBranchId || !current.branchId ||
        !source || source.sha256 !== input.sourceSha256 ||
        (input.attachTo !== null && !current.nodes.some(node => node.id === input.attachTo &&
          ["demand", "process", "economics"].includes(node.data.family)))) return "";
    get().record();
    const state = get();
    const taken = new Set(state.nodes.map((node) => node.id));
    let number = state.nextNodeNumber;
    while (taken.has(`evidence-${number}`)) number += 1;
    const id = `evidence-${number}`;
    const lane = state.nodes.filter((node) => node.data.family === "evidence").length;
    const node: BoardNode = {
      id,
      type: "card",
      position: { x: 40, y: 300 + lane * 140 },
      data: {
        family: "evidence",
        title: input.title,
        quote: input.quote,
        sourceTitle: input.sourceTitle,
        review: "unresolved",
        sourceId: input.sourceId,
        sourceStart: input.sourceStart,
        sourceEnd: input.sourceEnd,
        sourceSha256: input.sourceSha256,
        quoteContext: input.quoteContext,
      },
    };
    const anchor = input.attachTo;
    const edges = anchor
      ? [
          ...state.edges,
          {
            id: `evidence-${id}`,
            source: id,
            target: anchor,
            sourceHandle: "evidence_out",
            targetHandle: "evidence_in",
            relation: "attaches_evidence",
          } as BoardEdge,
        ]
      : state.edges;
    set({
      nodes: [...state.nodes, node],
      edges,
      nextNodeNumber: number + 1,
      selectedId: id,
      connectError: null,
    });
    clearSelectedEdge();
    get().touch();
    return id;
  },

  addProcess: () => {
    if (readOnly(get())) return "";
    get().record();
    const number = get().nextNodeNumber;
    const id = `step-${number}`;
    const state = get();
    const pool = state.nodes.find((node) => node.data.family === "constraint");
    const resourceId = pool?.data.resourceId ?? pool?.id ?? "operator";
    const selected = state.nodes.find((node) => node.id === state.selectedId);
    const anchor =
      selected?.data.family === "process"
        ? selected
        : [...state.nodes].reverse().find((node) => node.data.family === "process");
    const outgoing = anchor
      ? state.edges.find(
          (edge) => edge.relation === "flows_to" && edge.source === anchor.id,
        )
      : undefined;
    const economics = state.nodes.find((node) => node.data.family === "economics");
    const node: BoardNode = {
      id,
      type: "card",
      position: anchor
        ? { x: anchor.position.x + 20, y: anchor.position.y + 170 }
        : { x: 120 + (number - 1) * 36, y: 440 },
      data: {
        family: "process",
        title: `New step ${number}`,
        actor: "Shop operator",
        tag: "Rule Check",
        artifactIn: anchor?.data.artifactOut ?? "Order detail",
        artifactOut: "Checked order",
        owner: "Shop operator",
        resourceId,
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
    set((current) => {
      let edges = current.edges.filter((edge) => edge.id !== outgoing?.id);
      if (pool) {
        edges = [
          ...edges,
          {
            id: `pool-${id}`,
            source: pool.id,
            target: id,
            sourceHandle: "resource_out",
            targetHandle: "resource_in",
            relation: "uses_resource",
          } as BoardEdge,
        ];
      }
      if (anchor) {
        edges = [
          ...edges,
          {
            id: `flow-add-${id}`,
            source: anchor.id,
            target: id,
            sourceHandle: "volume_out",
            targetHandle: "volume_in",
            relation: "flows_to",
          } as BoardEdge,
        ];
        const next = outgoing?.target;
        const after = next ?? economics?.id;
        if (after) {
          edges = [
            ...edges,
            {
              id: `flow-add-out-${id}`,
              source: id,
              target: after,
              sourceHandle: "volume_out",
              targetHandle: "volume_in",
              relation: "flows_to",
            } as BoardEdge,
          ];
        }
      }
      return {
        nodes: [...current.nodes, node],
        edges,
        selectedId: id,
        nextNodeNumber: number + 1,
        connectError: null,
      };
    });
    clearSelectedEdge();
    get().touch();
    return id;
  },

  previewInsert: (edgeId, kind) => {
    const state = get();
    const edge = state.edges.find((candidate) => candidate.id === edgeId);
    if (!edge) {
      return { kind, plan: null, error: "That wire is no longer on the board." };
    }
    let number = state.nextNodeNumber;
    while (
      state.nodes.some((node) => node.id === `step-${number}` || node.id === `split-${number}`)
    ) {
      number += 1;
    }
    const demand = state.nodes.find((node) => node.data.family === "demand");
    const requested =
      typeof demand?.data.requestedUnits === "number"
        ? demand.data.requestedUnits
        : state.requestedUnits;
    return kind === "process"
      ? planProcessInsertion(state.nodes, state.edges, edge, number)
      : planSplitInsertion(state.nodes, state.edges, edge, number, requested);
  },

  applyRoutePlan: (plan) => {
    if (readOnly(get())) return;
    const state = get();
    const next = applyPlan({ nodes: state.nodes, edges: state.edges }, plan);
    // One record() and one touch() for the whole gesture: a drag, a click-click
    // pair, the form and an insertion each undo in one command.
    get().record();
    set({
      nodes: next.nodes,
      edges: next.edges,
      nextNodeNumber: nextNodeNumberFrom(next.nodes),
      selectedId: plan.selectId,
      connectError: null,
    });
    clearSelectedEdge();
    useWorkspace.getState().setPendingAnnouncement(plan.summary);
    get().touch();
  },

  insertProcess: (edgeId) => {
    if (readOnly(get())) return null;
    const preview = get().previewInsert(edgeId, "process");
    if (!preview.plan) {
      set({ connectError: preview.error });
      useWorkspace.getState().setPendingAnnouncement(preview.error ?? "Cannot insert a step there.");
      return null;
    }
    get().applyRoutePlan(preview.plan);
    return preview.plan.addNodes.find((node) => node.data.family === "process")?.id ?? null;
  },

  insertSplit: (edgeId) => {
    if (readOnly(get())) return null;
    if (!edgeId) {
      const state = get();
      if (state.nodes.some((node) => node.data.family === "decision")) {
        set({ connectError: "This version models one split per week; edit the existing split instead." });
        return null;
      }
      const selected = state.nodes.find((node) => node.id === state.selectedId);
      const anchor =
        selected?.data.family === "process"
          ? selected
          : [...state.nodes].reverse().find((node) => node.data.family === "process");
      if (!anchor) {
        set({ connectError: "Select a process step first; the split is inserted before it." });
        return null;
      }
      const incoming = state.edges.find(
        (edge) => edge.relation === "flows_to" && edge.target === anchor.id,
      );
      if (!incoming) {
        set({
          connectError:
            "The selected step has no incoming volume wire; the split is inserted on its input path.",
        });
        return null;
      }
      return get().insertSplit(incoming.id);
    }
    const preview = get().previewInsert(edgeId, "split");
    if (!preview.plan) {
      set({ connectError: preview.error });
      useWorkspace.getState().setPendingAnnouncement(preview.error ?? "Cannot insert a split there.");
      return null;
    }
    get().applyRoutePlan(preview.plan);
    return preview.plan.selectId;
  },

  connectPins: (first, second) => {
    if (first.direction === second.direction) {
      const text =
        first.direction === "out"
          ? `Cannot connect two source pins. Next: choose a target pin, or press Escape to cancel.`
          : `Cannot connect two target pins. Next: choose a source pin, or press Escape to cancel.`;
      set({ connectError: text });
      useWorkspace.getState().setPendingAnnouncement(text);
      useWorkspace.getState().clearPendingConnection();
      return false;
    }
    const source = first.direction === "out" ? first : second;
    const target = first.direction === "out" ? second : first;
    const connected = get().connectFromConnection({
      source: source.nodeId,
      sourceHandle: source.handle,
      target: target.nodeId,
      targetHandle: target.handle,
    });
    useWorkspace.getState().clearPendingConnection();
    return connected;
  },

  setEdgeContextLabel: (edgeId, label) => {
    if (readOnly(get())) return;
    const state = get();
    const edge = state.edges.find((candidate) => candidate.id === edgeId);
    if (!edge || edge.relation !== "context") {
      set({ connectError: "Only an annotation wire carries a context label." });
      return;
    }
    if ((edge.contextLabel ?? "information") === label) return;
    get().record();
    set({
      edges: state.edges.map((candidate) =>
        candidate.id === edgeId ? { ...candidate, contextLabel: label } : candidate,
      ),
      connectError: null,
    });
    get().touch();
  },

  addDecision: () => get().insertSplit(),

  applyMechanism: (presetId, options = {}) => {
    if (get().graphVersion >= 3) return { status: "rejected", previewId: null, reasons: ["Use the plan editor."] };
    if (readOnly(get())) return { status: "rejected", previewId: null, reasons: ["Open a What-If branch first."] };
    const preview = previewMechanism(get().nodes, get().edges, presetId, options);
    if (!preview) {
      return {
        status: "rejected" as const,
        previewId: null,
        reasons: ["That mechanism is not in this release."],
      };
    }
    if (!preview.applicability.ok) {
      return {
        status: "rejected" as const,
        previewId: preview.previewId,
        reasons: preview.applicability.reasons,
      };
    }
    if (preview.alreadyApplied) {
      // A fork is a distinct proposal, not a second mutation of the same route.
      return {
        status: options.fork ? ("fork_previewed" as const) : ("already_applied" as const),
        previewId: preview.previewId,
        reasons: [],
      };
    }
    get().record(`mechanism:${presetId}`);
    const next = applyPreview(get().nodes, get().edges, preview);
    set({ nodes: next.nodes, edges: next.edges, connectError: null });
    clearSelectedEdge();
    get().touch();
    return { status: "applied" as const, previewId: preview.previewId, reasons: [] };
  },

  addQuestionCard: (targetId, text) => {
    if (readOnly(get())) return null;
    get().record();
    const state = get();
    const target = state.nodes.find((node) => node.id === targetId);
    if (!target) return null;
    const number = state.nextNodeNumber;
    const id = `question-${number}`;
    const node: BoardNode = {
      id,
      type: "card",
      position: { x: target.position.x + 40, y: target.position.y + 220 },
      data: {
        family: "action",
        title: "Open question",
        verb: "Challenge",
        detail: text,
      },
    };
    const edge: BoardEdge = {
      id: `target-${id}`,
      source: id,
      target: targetId,
      sourceHandle: "action_out",
      targetHandle: "action_in",
      relation: "targets",
    };
    set({
      nodes: [...state.nodes, node],
      edges: [...state.edges, edge],
      nextNodeNumber: number + 1,
      selectedId: id,
      connectError: null,
    });
    clearSelectedEdge();
    get().touch();
    return id;
  },

  deleteNode: (id) => {
    if (readOnly(get())) return;
    const before = get();
    const prevEdgeId = useWorkspace.getState().selectedEdgeId;
    get().record();
    set((state) => ({
      nodes: state.nodes.filter((node) => node.id !== id),
      edges: state.edges.filter((edge) => edge.source !== id && edge.target !== id),
      selectedId: state.selectedId === id ? null : state.selectedId,
    }));
    const now = get();
    const rescue = rescueSelection({
      prevNodes: before.nodes, prevEdges: before.edges,
      prevSelectedId: before.selectedId, prevSelectedEdgeId: prevEdgeId,
      removedIds: [id], nextNodes: now.nodes, nextEdges: now.edges,
    });
    if (rescue.requested && rescue.survivorId) set({ selectedId: rescue.survivorId });
    if (prevEdgeId && !now.edges.some((edge) => edge.id === prevEdgeId)) clearSelectedEdge();
    get().touch();
  },

  deleteEdge: (id) => {
    if (readOnly(get())) return;
    const before = get();
    get().record();
    set((state) => ({
      edges: state.edges.filter((edge) => edge.id !== id),
      connectError: null,
    }));
    if (useWorkspace.getState().selectedEdgeId === id) {
      const now = get();
      const rescue = rescueSelection({
        prevNodes: before.nodes, prevEdges: before.edges,
        prevSelectedId: before.selectedId, prevSelectedEdgeId: id,
        removedIds: [id], nextNodes: now.nodes, nextEdges: now.edges,
      });
      if (rescue.requested && rescue.survivorId) set({ selectedId: rescue.survivorId });
      clearSelectedEdge();
    }
    get().touch();
  },

  connect: (sourceId, targetId, relation, contextLabel, sourceHandle, targetHandle) => {
    if (readOnly(get())) return false;
    const state = get();
    // One plan for every input mode: the form names no port, a drag names both,
    // and a click-click pair names the pins the person actually chose. The plan
    // forwards sourceHandle instead of letting the validator guess an arm.
    const planned = planConnect(
      { nodes: state.nodes, edges: state.edges },
      sourceId,
      sourceHandle ?? null,
      targetId,
      targetHandle ?? null,
      relation,
      contextLabel,
    );
    if (!planned.ok) {
      const text = describeRejection(planned);
      set({ connectError: text });
      useWorkspace.getState().setPendingAnnouncement(text);
      return false;
    }
    get().applyRoutePlan(planned);
    return true;
  },

  connectFromConnection: (connection) => {
    if (!connection.source || !connection.target) {
      const text = "A wire needs both ends. Next: choose a source pin and a target pin.";
      set({ connectError: text });
      useWorkspace.getState().setPendingAnnouncement(text);
      return false;
    }
    const relation = relationForHandles(connection.sourceHandle, connection.targetHandle);
    if (!relation) {
      const state = get();
      const sourceTitle =
        state.nodes.find((node) => node.id === connection.source)?.data.title ?? connection.source;
      const targetTitle =
        state.nodes.find((node) => node.id === connection.target)?.data.title ?? connection.target;
      const sourcePin = connection.sourceHandle ?? "that pin";
      const targetPin = connection.targetHandle ?? "that pin";
      const legal = connection.sourceHandle
        ? legalTargets(
            { nodes: state.nodes, edges: state.edges },
            { nodeId: connection.source, handle: connection.sourceHandle },
          )
        : [];
      const names = legal.slice(0, 3).map((target) => `“${target.title}”`);
      const next =
        names.length > 0
          ? `Next: connect “${sourceTitle}” (${sourcePin}) to ${names.join(", ")} instead.`
          : "Next: join a source pin to a pin of the same wire kind (volume, minutes, claim, action or context).";
      const text = `Cannot connect “${sourceTitle}” (${sourcePin}) to “${targetTitle}” (${targetPin}). Those pins carry different wire kinds. ${next}`;
      set({ connectError: text });
      useWorkspace.getState().setPendingAnnouncement(text);
      return false;
    }
    return get().connect(
      connection.source,
      connection.target,
      relation,
      relation === "context" ? "information" : undefined,
      connection.sourceHandle,
      connection.targetHandle,
    );
  },

  clearConnectError: () => set({ connectError: null }),

  /**
   * Freeze the question on the saved case. The denominator is the requested
   * volume as it stands, and the answer key is computed by the engine once, so
   * a later edit cannot quietly re-grade the answer.
   */
  openPredict: () => {
    const state = get();
    const demand = state.nodes.find((node) => node.data.family === "demand");
    const caseFile = freezePrediction({
      nodes: state.nodes,
      edges: state.edges,
      units: state.requestedUnits,
      unitLabel: demand?.data.unitLabel,
    });
    set({ predictOpen: true, prediction: null, predictCase: caseFile });
  },
  answerPredict: (prediction) => set({ prediction }),
  };
});

// Opening another project or branch replaces the whole board: a wire id from the
// old board must not select a wire of the same name on the new one.
useBlueprint.subscribe((state, previous) => {
  const pending = state.pendingSource;
  if (pending && (state.blueprintId !== pending.blueprintId || state.branchId !== pending.branchId ||
      state.rev !== pending.baseRev)) {
    useBlueprint.setState({pendingSource: null, sourceNotice: null});
  }
  if (state.blueprintId !== previous.blueprintId || state.branchId !== previous.branchId) {
    clearSelectedEdge();
  }
});
