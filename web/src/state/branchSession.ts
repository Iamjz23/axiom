import { api, ApiError, type Branch, type BranchMeta } from "../api/client";
import { toGraphPayload, type GraphPayload } from "../domain/snapshot";
import type { BoardEdge, BoardNode } from "../domain/types";

export type SaveState = "idle" | "saving" | "saved" | "unsaved" | "conflict" | "error";
type View = {
  blueprintId: string | null; branchId: string | null; rev: number; graphVersion: GraphPayload["schema_version"];
  branches: BranchMeta[];
  nodes: BoardNode[]; edges: BoardEdge[]; saveState: SaveState; saveError: string | null;
  saveUnconfirmed: boolean; conflictRev: number | null;
  groundTruthBranchId: string | null; practiceBranchId: string | null;
};
type Patch = Partial<View> & { history?: []; future?: []; lastEditKey?: null };
type Command = {
  id: string; epoch: number; branch: string; blueprint: string | null; localRev: number; baseRev: number;
  /** Immutable wire bytes in RAM only. A subsequent edit is a different command. */
  payload: string;
};
type Fork = Parameters<typeof api.forkBranch>[1];

export function snapshot(nodes: BoardNode[], edges: BoardEdge[], version: GraphPayload["schema_version"]): string {
  return JSON.stringify(toGraphPayload(nodes, edges, version));
}
const currentGraph = (s: View) => snapshot(s.nodes, s.edges, s.graphVersion);
const commandId = () => crypto.randomUUID().replaceAll("-", "");
const uncertain = (e: unknown) => !(e instanceof ApiError) || e.status >= 500;

/** Time out the first awaited request too. A lost reply never proves a rollback:
 * the server may have committed; only an identical command can settle it. */
export async function bounded<T>(pending: Promise<T>, ms = 15_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([pending, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The save could not be confirmed in time.")), ms);
    })]);
  } finally { clearTimeout(timer); }
}

function failure(error: unknown, command: Command): Patch {
  const message = error instanceof Error ? error.message : "Save failed.";
  if (uncertain(error)) return { saveState: "error", saveUnconfirmed: true, conflictRev: null,
    saveError: "Could not confirm the save. Retry the same request before continuing." };
  const problem = error as ApiError;
  if (problem.status === 409 && ["ground_truth_locked", "practice_baseline_locked", "revision_conflict",
    "save_command_conflict"].includes(problem.code)) {
    const next = (problem.body.details as { current_rev?: unknown } | undefined)?.current_rev;
    const conflictRev = problem.code === "revision_conflict" && typeof next === "number" &&
      Number.isSafeInteger(next) && next > command.baseRev ? next : null;
    return { saveState: "conflict", conflictRev, saveError: message, saveUnconfirmed: false,
      ...(problem.code === "ground_truth_locked" ? { groundTruthBranchId: command.branch } : {}),
      ...(problem.code === "practice_baseline_locked" ? { practiceBranchId: command.branch } : {}) };
  }
  return { saveState: "error", saveError: message, saveUnconfirmed: false, conflictRev: null };
}

export function matchesFork(branch: Branch, blueprint: string | null, parent: string, body: Fork) {
  return branch.id === body.child_id && branch.blueprint_id === blueprint && branch.parent_id === parent &&
    branch.parent_rev === body.base_rev && branch.rev === 0 && branch.name === body.name &&
    (!body.graph || body.graph.schema_version === branch.graph.schema_version);
}

/** One coordinator per store. Timers, requests and raw payloads are not part of
 * Zustand history, user files, the clipboard or any browser-backed cache. */
export class BranchSession {
  epoch = 0;
  private saved = "";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: Promise<void> | null = null;
  private uncertainWrite: Command | null = null;
  private forkKey: { request: string; id: string } | null = null;

  constructor(private read: () => View, private set: (update: Patch) => void,
    private locked: (confirming?: boolean) => boolean, private editing: () => boolean) {}

  get busy() { return this.pending !== null; }
  clearTimer() {
    if (this.timer != null) clearTimeout(this.timer);
    this.timer = null;
  }
  reset(saved = "") {
    this.clearTimer();
    this.epoch++;
    this.saved = saved;
    this.pending = this.uncertainWrite = this.forkKey = null;
  }
  touch() {
    const s = this.read();
    if (!s.branchId || this.locked() || s.saveState === "conflict" || s.saveUnconfirmed) return;
    this.set({ saveState: "unsaved" });
    this.clearTimer();
    this.timer = setTimeout(() => { this.timer = null; void this.save(); }, 500);
  }

  private current(c: Command) {
    const s = this.read();
    return this.epoch === c.epoch && s.branchId === c.branch && s.blueprintId === c.blueprint && s.rev === c.localRev;
  }

  /** Drain one immutable command at a time. A second edit (including Undo back
   * to the old saved graph) stays unsaved until its own acknowledgment. */
  private async drain(epoch: number, replace?: number) {
    while (epoch === this.epoch) {
      const s = this.read();
      if (!s.branchId || this.locked(!!this.uncertainWrite) || this.editing()) return;
      const command = this.uncertainWrite ?? {
        epoch, id: commandId(), branch: s.branchId, blueprint: s.blueprintId,
        localRev: s.rev, baseRev: replace ?? s.rev, payload: currentGraph(s),
      };
      if (!this.current(command)) return;
      if (!this.uncertainWrite && replace == null && command.payload === this.saved) {
        this.set({ saveState: "saved", saveError: null, saveUnconfirmed: false, conflictRev: null });
        return;
      }
      const graph = JSON.parse(command.payload) as GraphPayload;
      this.set({ saveState: "saving", saveError: null, conflictRev: null });
      try {
        const ack = await bounded(api.saveBranch(command.branch, command.baseRev, graph, command.id));
        if (!this.current(command)) return;
        if (ack.id !== command.branch || ack.rev !== command.baseRev + 1 || !Number.isSafeInteger(ack.rev) ||
            (ack.ground_truth_branch_id !== undefined && ack.ground_truth_branch_id !== command.branch) ||
            (s.groundTruthBranchId === command.branch && (!ack.replayed || ack.ground_truth_branch_id !== command.branch)))
          throw new Error("Save acknowledgment does not match.");
        this.saved = command.payload;
        this.uncertainWrite = null;
        replace = undefined;
        const locked = ack.ground_truth_branch_id === command.branch;
        const latest = this.read();
        const changed = this.editing() || snapshot(latest.nodes, latest.edges, graph.schema_version) !== this.saved;
        this.set({
          // Forking makes this branch a comparison baseline. Publish its
          // confirmed revision atomically with the current-branch receipt;
          // never infer one from a pending edit or roll back a fresher list.
          branches: latest.branches.map(b => b.id === command.branch && b.rev < ack.rev ? { ...b, rev: ack.rev } : b),
          rev: ack.rev, graphVersion: graph.schema_version, saveUnconfirmed: false, conflictRev: null,
          saveState: locked && changed ? "conflict" : changed ? "unsaved" : "saved",
          saveError: locked && changed ? "The original is now locked. Reload its confirmed revision." : null,
          ...(locked ? { groundTruthBranchId: command.branch, history: [], future: [], lastEditKey: null } : {}),
        });
        if (!changed || locked) return;
      } catch (error) {
        if (!this.current(command)) return;
        this.clearTimer();
        this.uncertainWrite = uncertain(error) ? command : null;
        this.set(failure(error, command));
        return;
      }
    }
  }

  save(mode?: "retry" | "replace"): Promise<void> {
    if (this.pending) return this.pending;
    const s = this.read();
    if (!s.branchId || this.locked(!!this.uncertainWrite) || this.editing() ||
        (mode === "replace" && (s.saveState !== "conflict" || s.conflictRev == null)) ||
        (mode !== "replace" && s.saveState === "conflict") ||
        (!mode && (s.saveState === "error" || s.saveUnconfirmed))) return Promise.resolve();
    const epoch = this.epoch;
    this.clearTimer();
    const pending = this.drain(epoch, mode === "replace" ? s.conflictRev! : undefined)
      .finally(() => { if (this.pending === pending) this.pending = null; });
    this.pending = pending;
    return pending;
  }

  async flush() {
    const before = this.read(), epoch = this.epoch;
    if (!before.branchId) return;
    await bounded(this.save(), 30_000);
    const after = this.read();
    if (epoch !== this.epoch || before.branchId !== after.branchId || before.blueprintId !== after.blueprintId)
      throw new Error("The active branch changed. Try again.");
    if (this.busy || after.saveState !== "saved" || after.saveUnconfirmed || this.editing() ||
        (this.saved && currentGraph(after) !== this.saved))
      throw new Error(after.saveError || "Save the active branch before continuing.");
  }

  /** A GET by child ID cannot prove the graph, name or source revision. Only
   * replay the exact POST: the server validates its normalized graph and lineage.
   * Keep the key across a second lost reply until adoption changes the epoch. */
  async fork(parent: string, input: Omit<Fork, "child_id">, current: () => boolean) {
    const blueprint = this.read().blueprintId;
    const request = JSON.stringify([parent, input]);
    if (this.forkKey?.request !== request) this.forkKey = { request, id: "br_" + commandId().slice(0,12) };
    const wire = JSON.stringify({ ...input, child_id: this.forkKey.id });
    const send = () => bounded(api.forkBranch(parent, JSON.parse(wire)));
    let child: Branch;
    try { child = await send(); }
    catch (error) {
      if (!uncertain(error) || !current()) throw error;
      child = await send();
    }
    if (!matchesFork(child, blueprint, parent, JSON.parse(wire)))
      throw new Error("This variant does not match the requested fork.");
    return child;
  }
}
