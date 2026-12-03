/**
 * Shared workspace state: one selection model for outline, canvas and phone,
 * plus the small bounded navigation stack the plan requires (selection, view,
 * scroll anchor, viewport) and pending-command bookkeeping.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppState } from "../routes/app";
import type { Node } from "../api/generated";
import { NotebookSync, type SyncStatus } from "../sync/notebook_events";
import type { RunProgress } from "../sync/event_cursor";
import { ancestors, childrenOf, type BranchModel, type NotebookModel } from "../sync/model";

export type ViewMode = "outline" | "canvas";

export type FocusFrame = {
  branchId: string;
  nodeId: string | null;
  mode: ViewMode;
  scrollAnchor: number;
  viewport: { x: number; y: number; zoom: number } | null;
};

export type PendingCommand = {
  commandId: string;
  label: string;
  nodeId: string | null;
  queuedAt: number;
};

export type WorkspaceState = {
  model: NotebookModel | null;
  branch: BranchModel | null;
  branchId: string | null;
  status: SyncStatus;
  error: string | null;
  selectedId: string | null;
  mode: ViewMode;
  expanded: Set<string>;
  pending: PendingCommand[];
  syncing: boolean;
  /** Transient run progress from the stream; never part of canonical state. */
  progress: RunProgress | null;
  select: (nodeId: string | null, options?: { keepHistory?: boolean }) => void;
  setMode: (mode: ViewMode) => void;
  toggleExpanded: (nodeId: string) => void;
  setExpanded: (nodeId: string, open: boolean) => void;
  switchBranch: (branchId: string) => void;
  goBack: () => boolean;
  canGoBack: boolean;
  breadcrumb: Node[];
  reload: () => Promise<void>;
  onCommandQueued: (commandId: string, label: string, nodeId: string | null) => void;
  sync: NotebookSync | null;
};

export function useWorkspace(state: AppState, notebookId: string): WorkspaceState {
  const { client, session, sessionChecked, announce } = state;
  const [model, setModel] = useState<NotebookModel | null>(null);
  const [branchId, setBranchId] = useState<string | null>(null);
  const [status, setStatus] = useState<SyncStatus>({ state: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<ViewMode>("outline");
  const [expanded, setExpandedSet] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<PendingCommand[]>([]);
  const [progress, setProgress] = useState<RunProgress | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [history, setHistory] = useState<FocusFrame[]>([]);
  const syncRef = useRef<NotebookSync | null>(null);
  const viewportRef = useRef<{ x: number; y: number; zoom: number } | null>(null);

  const recordFrame = useCallback(() => {
    setHistory((frames) => {
      const frame: FocusFrame = {
        branchId: branchId ?? "",
        nodeId: selectedId,
        mode,
        scrollAnchor: window.scrollY,
        viewport: viewportRef.current,
      };
      return [...frames.slice(-24), frame];
    });
  }, [branchId, selectedId, mode]);

  const select = useCallback(
    (nodeId: string | null) => {
      if (nodeId === selectedId) return;
      recordFrame();
      setSelectedId(nodeId);
      const params = new URLSearchParams(window.location.search);
      if (nodeId) {
        params.set("node", nodeId);
        if (branchId) params.set("branch", branchId);
      } else {
        // Dismissing an object must leave the URL honest. Keeping ?node=<dismissed>
        // makes the restore effect below re-select it on the next render, which
        // re-opens the inspector and steals the caret the close handler restored.
        params.delete("node");
      }
      const query = params.toString();
      window.history.replaceState({}, "", `/n/${notebookId}${query ? `?${query}` : ""}`);
    },
    [branchId, notebookId, recordFrame, selectedId],
  );

  const goBack = useCallback(() => {
    let moved = false;
    setHistory((frames) => {
      const frame = frames[frames.length - 1];
      if (!frame) return frames;
      moved = true;
      setSelectedId(frame.nodeId);
      setMode(frame.mode);
      if (frame.branchId) setBranchId(frame.branchId);
      window.requestAnimationFrame(() => window.scrollTo({ top: frame.scrollAnchor }));
      return frames.slice(0, -1);
    });
    return moved;
  }, []);

  const reload = useCallback(async () => {
    if (!syncRef.current) return;
    setSyncing(true);
    try {
      await syncRef.current.resync();
    } finally {
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    // Wait for the session probe: opening a stream before it resolves would set a
    // spurious "sign in" error that then persists for the whole visit.
    if (!sessionChecked) return;
    if (!session) {
      setError("Sign in to open this notebook.");
      return;
    }
    setError(null);
    const sync = new NotebookSync(
      {
        snapshot: (id) => client.snapshot(id),
        events: (id, after) => client.events(id, after),
        stream: (id, after) => client.stream(id, after),
      },
      notebookId,
      (next) => {
        setModel(next);
        if (!branchId) {
          // Default to the PARENT branch, never "whichever the server listed
          // first": once a notebook has a fork, insertion order is not a promise,
          // and opening onto a fork silently shows the reader a copy instead of
          // the original.
          const all = Object.values(next.branches);
          const parent = all.find((b) => !b.parent_branch_id) ?? all[0];
          if (parent) setBranchId(parent.branch_id);
        }
      },
      (next) => setStatus(next),
      (next) => setProgress(next),
    );
    syncRef.current = sync;
    void sync.start().catch((err) => setError(err instanceof Error ? err.message : "failed"));
    return () => {
      sync.dispose();
      syncRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, notebookId, session, sessionChecked]);

  const branch = useMemo(() => {
    if (!model || !branchId) return null;
    return model.branches[branchId] ?? null;
  }, [model, branchId]);

  // Restore a target from the URL, or open the first root, exactly once per
  // notebook/branch. It must NOT run whenever selection is null: a user who
  // dismisses the inspector would have it reopened for them, stealing the caret.
  const restoredFor = useRef<string | null>(null);
  useEffect(() => {
    if (!branch || selectedId) return;
    const key = `${notebookId}:${branchId ?? ""}`;
    if (restoredFor.current === key) return;
    const params = new URLSearchParams(window.location.search);
    const requested = params.get("node");
    const requestedBranch = params.get("branch");
    if (requestedBranch && model?.branches[requestedBranch]) setBranchId(requestedBranch);
    restoredFor.current = key;
    if (requested && branch.nodes[requested]) {
      setSelectedId(requested);
      const chain = ancestors(branch, requested);
      setExpandedSet((current) => {
        const next = new Set(current);
        for (const node of chain) next.add(node.node_id);
        return next;
      });
      return;
    }
    const roots = childrenOf(branch, null);
    if (roots[0]) setSelectedId(roots[0].node_id);
  }, [branch, model, selectedId, notebookId, branchId]);

  useEffect(() => {
    if (!model || pending.length === 0) return;
    const remaining = pending.filter((item) => item.nodeId && model.branches[branchId ?? ""]?.nodes[item.nodeId]);
    if (remaining.length !== pending.length) setPending(remaining);
  }, [model, pending, branchId]);

  const setExpanded = useCallback((nodeId: string, open: boolean) => {
    setExpandedSet((current) => {
      const next = new Set(current);
      if (open) next.add(nodeId);
      else next.delete(nodeId);
      return next;
    });
  }, []);

  const toggleExpanded = useCallback(
    (nodeId: string) => {
      setExpandedSet((current) => {
        const next = new Set(current);
        if (next.has(nodeId)) next.delete(nodeId);
        else next.add(nodeId);
        return next;
      });
    },
    [],
  );

  const switchBranch = useCallback(
    (next: string) => {
      if (next === branchId) return;
      recordFrame();
      setBranchId(next);
      setSelectedId(null);
      announce("Switched branch.");
    },
    [announce, branchId, recordFrame],
  );

  useEffect(() => {
    if (status.state === "live" && model) announce("Notebook saved.");
  }, [announce, model, status.state]);

  const breadcrumb = useMemo(() => {
    if (!branch || !selectedId) return [];
    return [...ancestors(branch, selectedId), branch.nodes[selectedId]].filter(
      (node): node is Node => Boolean(node),
    );
  }, [branch, selectedId]);

  const onCommandQueued = useCallback(
    (commandId: string, label: string, nodeId: string | null) => {
      // Pending work is local intent, kept outside canonical state so a snapshot
      // refresh can never silently erase what the user asked for.
      setPending((current) => [...current, {
        commandId, label, nodeId, queuedAt: Date.now(),
      }]);
    },
    [],
  );

  return {
    model,
    branch,
    branchId,
    status,
    error,
    selectedId,
    mode,
    expanded,
    pending,
    syncing,
    progress,
    select,
    setMode,
    toggleExpanded,
    setExpanded,
    switchBranch,
    goBack,
    canGoBack: history.length > 0,
    breadcrumb,
    reload,
    onCommandQueued,
    sync: syncRef.current,
  };
}

export type { BranchModel, NotebookModel };
