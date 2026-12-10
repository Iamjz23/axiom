import { create } from "zustand";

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
  | "field-records";

/**
 * The one active panel. `invokerId` is the DOM id of the control that opened it
 * (null when that control had no id), so focus can return there on close.
 */
export type ActivePanel = {
  type: PanelType;
  targetId?: string;
  invokerId: string | null;
};

type WorkspaceState = {
  panel: ActivePanel | null;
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
