import { create } from "zustand";
import type { Layer, Relation } from "../domain/types";

/**
 * Unsaved UI state (UX-02): which panel is open and which control opened it.
 *
 * This is a separate store from `state/blueprint.ts` on purpose. Nothing here is
 * part of a case: it is never saved, never undone and never changes a computed
 * answer, so a panel opening cannot invalidate a save or a digest.
 */

/** One entry per drawer or panel the workbench can open. */
export type PanelType =
  | "sources"
  | "fieldlog"
  | "compare"
  | "trace"
  | "return"
  | "register"
  | "drill"
  | "export"
  | "opportunities"
  | "templates"
  | "ai"
  | "projects"
  | "library"
  | "import"
  | "trials"
  | "protocol"
  | "outcomes"
  | "review"
  | "field-records"
  | "intent"
  | "returnScreen"
  | "skills"
  | "friction";

/**
 * The one active panel. `invokerId` is the DOM id of the control that opened it
 * (null when that control had no id), so focus can return there on close.
 */
export type ActivePanel = {
  type: PanelType;
  targetId?: string;
  invokerId: string | null;
};

/**
 * W5c.1/W5c.3: the trial open on the canvas. The baseline is the root branch the
 * trial was forked from; `candidateId` is the branch being tried. It is UI state
 * only — nothing about a trial is saved, and closing it changes no graph.
 */
export type Trial = {
  baselineId: string;
  baselineName: string;
  candidateId: string;
};

/**
 * A connection begun from one pin (W5a). The second pin completes it through the
 * same validator as a drag or the form; Esc cancels and nothing is saved.
 */
export type PendingConnection = {
  nodeId: string;
  handle: string;
  title: string;
  relation: Relation;
  direction: "in" | "out";
};

type WorkspaceState = {
  panel: ActivePanel | null;
  /** W5b: the reading layer. It changes no number and is never saved. */
  layer: Layer;
  setLayer: (layer: Layer) => void;
  /** The pin a click or keyboard connection started from. */
  pendingConnection: PendingConnection | null;
  startPendingConnection: (pin: PendingConnection) => void;
  clearPendingConnection: () => void;
  /**
   * The wire the inspector is showing, or null. Mutually exclusive with a
   * selected card: `useBlueprint().selectEdge` clears the card, and the graph
   * store clears this on a card selection, undo, redo, removing the wire and
   * applying a graph. It is never saved.
   */
  selectedEdgeId: string | null;
  /**
   * UX-04: the arm whose case set is isolated on the board. Opened from the
   * arm's count on the canvas or from the selected wire's inspector.
   */
  caseArm: { edgeId: string; arm: "standard" | "exception" } | null;
  setCaseArm: (arm: { edgeId: string; arm: "standard" | "exception" } | null) => void;
  setSelectedEdge: (id: string | null) => void;
  /**
   * A request to move DOM focus to a card, made when the selected object was
   * removed and the nearest survivor took its place (W4a.6). Blueprint.tsx
   * performs the focus and clears the request by matching seq.
   */
  focusRequest: { nodeId: string; seq: number } | null;
  requestNodeFocus: (nodeId: string) => void;
  clearFocusRequest: (seq: number) => void;
  /** A survivor, selection or outline message waiting for the live region (W4a.6, W4c). */
  pendingAnnouncement: string | null;
  /**
   * Bumped on every request. The same sentence twice is a real event (the same
   * card selected again), and an identical string would otherwise leave the
   * store unchanged, so the second message would never be spoken.
   */
  announcementSeq: number;
  setPendingAnnouncement: (text: string | null) => void;
  /** W5c: the open trial, or null. The panel and the canvas overlay both read it. */
  trial: Trial | null;
  openTrial: (trial: Trial) => void;
  closeTrial: () => void;
  /** A comparison parked for this visit; the branch itself is untouched. */
  trialPaused: boolean;
  setTrialPaused: (paused: boolean) => void;
  /** W5c.1: show the baseline's removed cards as ghosts on the candidate canvas. */
  showRemoved: boolean;
  setShowRemoved: (show: boolean) => void;
  /** Open a panel. A panel that is already open is replaced, never stacked. */
  openPanel: (type: PanelType, options?: { targetId?: string; invokerId?: string | null }) => void;
  /**
   * Close the active panel. With a `type`, close only when that panel is the
   * active one, so a panel's own late `onClose` cannot close its replacement.
   */
  closePanel: (type?: PanelType) => void;
};

function focusedId(): string | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement as HTMLElement | null;
  return active && active !== document.body && active.id ? active.id : null;
}

export const useWorkspace = create<WorkspaceState>((set) => ({
  panel: null,
  layer: "work",
  setLayer: (layer) => set((state) => (state.layer === layer ? state : { layer })),
  pendingConnection: null,
  startPendingConnection: (pin) => set({ pendingConnection: pin }),
  clearPendingConnection: () =>
    set((state) => (state.pendingConnection ? { pendingConnection: null } : state)),
  selectedEdgeId: null,
  caseArm: null,
  setCaseArm: (caseArm) => set({ caseArm }),
  setSelectedEdge: (id) => set((state) => (state.selectedEdgeId === id ? state : { selectedEdgeId: id })),
  focusRequest: null,
  requestNodeFocus: (nodeId) =>
    set((state) => ({ focusRequest: { nodeId, seq: (state.focusRequest?.seq ?? 0) + 1 } })),
  clearFocusRequest: (seq) =>
    set((state) => (state.focusRequest?.seq === seq ? { focusRequest: null } : state)),
  pendingAnnouncement: null,
  announcementSeq: 0,
  setPendingAnnouncement: (text) =>
    set((state) => ({ pendingAnnouncement: text, announcementSeq: state.announcementSeq + 1 })),
  trial: null,
  openTrial: (trial) => set({ trial, trialPaused: false, showRemoved: true }),
  closeTrial: () => set({ trial: null, trialPaused: false, showRemoved: true }),
  trialPaused: false,
  setTrialPaused: (paused) => set({ trialPaused: paused }),
  showRemoved: true,
  setShowRemoved: (show) => set({ showRemoved: show }),
  openPanel: (type, options = {}) =>
    set(() => ({
      panel: {
        type,
        ...(options.targetId === undefined ? {} : { targetId: options.targetId }),
        invokerId: options.invokerId === undefined ? focusedId() : options.invokerId,
      },
    })),
  closePanel: (type) =>
    set((state) => (type !== undefined && state.panel?.type !== type ? state : { panel: null })),
}));
