/**
 * The notebook workspace: one route serving desktop, tablet and phone.
 *
 * Layout is a CSS concern; state is shared. The same selection, branch and
 * expansion drive the outline, the canvas and the phone reader, so switching
 * views or rotating a device reselects the same semantic object.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { AppState } from "../routes/app";
import { errorText } from "../routes/app";
import { NotebookCanvas } from "../canvas/notebook_canvas";
import { useIsPhone } from "../components/use_media";
import { CommandBar } from "./command_bar";
import { NodeInspector } from "./node_inspector";
import { NodeEditor } from "./node_editor";
import { createOutbox } from "../sync/outbox";
import { drafts } from "../sync/draft_cache";
import { ConflictSheet, type ConflictDecision, type ConflictIntent, type ConflictState } from "../sync/conflict_sheet";
import { resolveConflict } from "../sync/conflict_resolution";
import { DiscoveryInbox } from "./DiscoveryInbox";
import { Outline } from "./outline";
import { ScenarioComparison } from "./ScenarioComparison";
import { useWorkspace } from "./workspace_state";
import { childrenOf, type BranchModel } from "../sync/model";

type Props = { state: AppState; notebookId: string };

const DEVICE_KEY = "axiom.device_id";
const VIEW_KEY = "axiom.view_id";

/** A stable per-browser device id: layout rows are scoped to it. */
function deviceIdentity(): { deviceId: string; viewId: string } {
  const read = (key: string) => {
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const created = crypto.randomUUID();
    localStorage.setItem(key, created);
    return created;
  };
  try {
    return { deviceId: read(DEVICE_KEY), viewId: read(VIEW_KEY) };
  } catch {
    // Storage denied: fall back to a per-session id rather than failing to open.
    return { deviceId: crypto.randomUUID(), viewId: crypto.randomUUID() };
  }
}

export function Notebook({ state, notebookId }: Props) {
  const phone = useIsPhone();
  const workspace = useWorkspace(state, notebookId);
  const { model, branch, branchId, status, error, selectedId, mode, expanded } = workspace;
  const [systemWide, setSystemWide] = useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [packetAttached, setPacketAttached] = useState(false);
  const [forking, setForking] = useState(false);
  const [forkOpen, setForkOpen] = useState(false);
  const [forkName, setForkName] = useState("");
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [resolving, setResolving] = useState(false);
  const [conflictError, setConflictError] = useState<string | null>(null);
  // The frontier panel is closed by default: a notebook opens on its content, and
  // a queue of open questions is advice rather than the work itself.
  const [frontierOpen, setFrontierOpen] = useState(false);
  // Likewise the scenario panel: a fork's arithmetic is a question a reader asks,
  // not the page they land on.
  const [scenarioOpen, setScenarioOpen] = useState(false);
  const identity = useMemo(deviceIdentity, []);

  /**
   * Fork the current branch. A fork is how two versions of an investigation
   * coexist: it copies state at a sequence and leaves the parent untouched, so
   * nothing already accepted is lost.
   *
   * `window.prompt` was the first attempt and was wrong twice over: browsers block
   * it during automated runs, and it is not a keyboard- or screen-reader-friendly
   * control. The name is now an inline field, so the action is reachable without a
   * modal the page cannot see.
   */
  const forkNow = useCallback(async (name: string) => {
    if (!branchId) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setActionError("A fork needs a name.");
      return;
    }
    setForking(true);
    setActionError(null);
    try {
      const result = await state.client.forkBranch(notebookId, {
        branch_id: branchId,
        new_branch_id: crypto.randomUUID(),
        name: trimmed,
        base_seq: 0,
        command_id: crypto.randomUUID(),
      });
      state.announce(`Forked to "${trimmed}".`);
      setForkName("");
      setForkOpen(false);
      workspace.switchBranch(result.new_branch_id);
      await workspace.reload();
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setForking(false);
    }
  }, [branchId, notebookId, state, workspace]);

  /**
   * Open the conflict sheet. A 409 carries the revision but NOT the other side's
   * text, so the current head is read before the sheet opens: showing the stale
   * prop as "current version" would be a lie about what the server holds.
   */
  const raiseConflict = useCallback(async (intent: ConflictIntent) => {
    setConflictError(null);
    try {
      const snapshot = await state.client.snapshot(notebookId);
      const live = snapshot.branches
        .flatMap((entry) => entry.nodes)
        .find((entry) => entry.node_id === intent.nodeId);
      if (!live) {
        // The object is gone from every branch. There is nothing to merge with,
        // so the draft stays and the person is told rather than shown an empty
        // "current version".
        setActionError("The object this text belonged to no longer exists. Your draft is kept.");
        return;
      }
      setConflict({
        ...intent,
        notebookSeq: snapshot.seq,
        theirs: { title: live.title, body: live.body, revision: live.revision },
      });
    } catch (err) {
      setActionError(errorText(err));
    }
  }, [notebookId, state]);

  const resolveNow = useCallback(async (decision: ConflictDecision) => {
    if (!conflict || !branchId) return;
    setResolving(true);
    setConflictError(null);
    try {
      const outcome = await resolveConflict(
        {
          client: state.client,
          notebookId,
          branchId,
          newId: () => crypto.randomUUID(),
        },
        conflict,
        decision,
      );
      if (outcome.kind === "conflict") {
        // The object moved again while the sheet was open: refresh the other side
        // and keep the sheet up, rather than claiming a save that never happened.
        setConflict(outcome.conflict);
        setConflictError("This object changed again. Review the newer version and choose once more.");
        return;
      }
      if (outcome.kind === "failed") {
        setConflictError(outcome.message);
        return;
      }
      if (outcome.kind === "discarded") {
        outbox.remove(conflict.queuedCommandId ?? "");
        const scope = {
          userId: state.session?.user_id ?? "",
          notebookId,
          nodeId: conflict.nodeId,
        };
        if (scope.userId) drafts.clear(scope);
        state.announce("Kept the current version. Your draft was discarded.");
      } else {
        if (conflict.queuedCommandId) outbox.remove(conflict.queuedCommandId);
        const scope = {
          userId: state.session?.user_id ?? "",
          notebookId,
          nodeId: conflict.nodeId,
        };
        if (scope.userId) drafts.clear(scope);
        state.announce(
          decision.choice === "fork"
            ? `Saved your text on a new branch. Revision ${conflict.theirs.revision} is untouched.`
            : "Saved the merged text as a new revision.",
        );
        if (decision.choice === "fork") workspace.switchBranch(outcome.branchId);
      }
      setConflict(null);
      await workspace.reload();
    } catch (err) {
      setConflictError(errorText(err));
    } finally {
      setResolving(false);
    }
  }, [branchId, conflict, notebookId, state, workspace]);

  const [activeRunId, setActiveRunId] = useState<string | null>(null);

  /** Stable handler identities: NodeEditor's drain depends on them, and a new
   * closure per render would recreate its callback and re-run its effect. */
  const selectNode = useCallback((id: string) => workspace.select(id), [workspace]);
  const openConflict = useCallback((intent: ConflictIntent) => void raiseConflict(intent),
                                    [raiseConflict]);

  /**
   * Cancel the run in flight. Cancellation is fenced server-side (M2.5 proves a
   * late worker write is refused), so the UI's job is only to ask and then show
   * the terminal state honestly — a cancelled run must never look completed.
   */
  const cancelDraft = useCallback(async () => {
    if (!activeRunId) return;
    try {
      await state.client.cancelRun(notebookId, activeRunId);
      state.announce("Cancelled. Nothing further will be written.");
      setActiveRunId(null);
      await workspace.reload();
    } catch (err) {
      setDraftError(errorText(err));
    }
  }, [activeRunId, notebookId, state, workspace]);

  /**
   * Drafting is an explicit, bounded run: the API admits it, the worker proposes
   * typed operations and the event stream delivers them. Nothing is written by
   * the client, and cancelling leaves the topic saved.
   */
  const draftBlueprint = useCallback(async () => {
    if (!branchId) return;
    setDrafting(true);
    setDraftError(null);
    try {
      const { run } = await state.client.startRun(notebookId, {
        schema_version: 1,
        command_id: crypto.randomUUID(),
        branch_id: branchId,
        selected_node_ids: [],
        scope_kind: "node",
        action: "blueprint",
        objective: `Draft the starting outline for "${model?.title ?? "this notebook"}"`,
      });
      setActiveRunId(run.run_id);
      state.announce(`Drafting started (${run.state}).`);
      // The worker runs out of process; poll the run until it leaves queued/running.
      const started = Date.now();
      while (Date.now() - started < 30_000) {
        await new Promise((resolve) => setTimeout(resolve, 700));
        const snap = await state.client.snapshot(notebookId);
        const current = snap.runs.find((r) => r.run_id === run.run_id);
        if (!current) break;
        if (["completed", "failed", "paused", "cancelled"].includes(current.state)) {
          if (current.state === "failed") {
            setDraftError(
              `The draft run failed (${current.stop_reason ?? "provider error"}). ` +
                "Nothing was written and no replay output was substituted.",
            );
          }
          break;
        }
      }
      await workspace.reload();
    } catch (err) {
      setDraftError(errorText(err));
    } finally {
      setDrafting(false);
    }
  }, [branchId, model?.title, notebookId, state, workspace]);

  /** Attach authorized reference material so drafted claims can cite a passage. */
  const attachEvidence = useCallback(async () => {
    setAttaching(true);
    setAttachError(null);
    try {
      const result = await state.client.attachPacket(notebookId);
      setPacketAttached(true);
      state.announce(
        result.imported
          ? `Attached ${result.source_count} sources and ${result.passage_count} passages.`
          : `Reference material was already attached (${result.source_count} sources).`,
      );
      await workspace.reload();
    } catch (err) {
      setAttachError(errorText(err));
    } finally {
      setAttaching(false);
    }
  }, [notebookId, state, workspace]);

  const selected = selectedId && branch ? branch.nodes[selectedId] ?? null : null;
  const selectionNodes = useMemo(
    () => (branch ? selection.map((id) => branch.nodes[id]) : []).filter(
      (node): node is NonNullable<typeof node> => Boolean(node),
    ),
    [branch, selection],
  );

  // Rotation and view switches must not lose the selection or the open sheet.
  useEffect(() => {
    setSheetOpen(false);
  }, [phone]);

  // Focus restoration on close is owned by the Outline, which holds the rows and
  // the roving tab stop. Doing it here would race the re-render that recreates
  // them, so the close handler only clears the selection.

  const move = useCallback(
    async (nodeId: string, parentId: string | null, beforeNodeId: string | null) => {
      if (!branch || !branchId) return;
      const node = branch.nodes[nodeId];
      if (!node) return;
      setActionError(null);
      try {
        await state.client.command(notebookId, {
          schema_version: 1,
          command_id: crypto.randomUUID(),
          branch_id: branchId,
          operations: [{
            kind: "move_outline", node_id: nodeId,
            expected_revision: node.revision,
            parent_id: parentId, before_node_id: beforeNodeId,
          }],
        });
        state.announce("Outline reordered.");
      } catch (err) {
        setActionError(errorText(err));
      }
    },
    [branch, branchId, notebookId, state],
  );

  // One queue per account+notebook: a queued write belongs to one identity and is
  // never replayed under another.
  const outbox = useMemo(
    () => createOutbox(state.session?.user_id ?? "", notebookId),
    [state.session?.user_id, notebookId],
  );

  /**
   * Send one command. `ApiError` already carries the HTTP status, so the editor
   * can tell a refusal (4xx, never retried) from a network fault (retryable)
   * without guessing.
   */
  const sendCommand = useCallback(
    async (body: { command_id: string; branch_id: string; operations: unknown[] }) => {
      await state.client.command(notebookId, {
        schema_version: 1,
        command_id: body.command_id,
        branch_id: body.branch_id,
        operations: body.operations,
      });
    },
    [notebookId, state],
  );

  /** Add a human-authored node, optionally under a parent. */
  const addNode = useCallback(
    async (title: string, parentId: string | null) => {
      if (!branchId) return;
      const trimmed = title.trim();
      if (!trimmed) return;
      setActionError(null);
      const nodeId = crypto.randomUUID();
      try {
        await state.client.command(notebookId, {
          schema_version: 1,
          command_id: crypto.randomUUID(),
          branch_id: branchId,
          operations: [{
            kind: "create_node",
            node_id: nodeId,
            node_type: "note",
            title: trimmed,
            body: "",
            epistemic_status: "unknown",
          }],
        });
        // Nesting is the outline's job, not a typed edge: move_outline reparents
        // and is the only path that can prove containment stays acyclic.
        if (parentId) {
          await state.client.command(notebookId, {
            schema_version: 1,
            command_id: crypto.randomUUID(),
            branch_id: branchId,
            operations: [{
              kind: "move_outline",
              node_id: nodeId,
              expected_revision: 1,
              parent_id: parentId,
              before_node_id: null,
            }],
          });
        }
        state.announce(parentId ? "Added a note under the selected object." : "Added a note.");
        await workspace.reload();
        workspace.select(nodeId);
      } catch (err) {
        setActionError(errorText(err));
      }
    },
    [branchId, notebookId, state, workspace],
  );

  /** Rename or reword an existing node, guarded by its revision. */
  const editNode = useCallback(
    async (nodeId: string, patch: { title?: string; body?: string }) => {
      if (!branch || !branchId) return true;
      const node = branch.nodes[nodeId];
      if (!node) return true;
      const clean: { title?: string; body?: string } = {};
      if (patch.title !== undefined && patch.title.trim() && patch.title.trim() !== node.title) {
        clean.title = patch.title.trim();
      }
      if (patch.body !== undefined && patch.body !== node.body) {
        clean.body = patch.body;
      }
      if (Object.keys(clean).length === 0) return true;
      setActionError(null);
      try {
        await state.client.command(notebookId, {
          schema_version: 1,
          command_id: crypto.randomUUID(),
          branch_id: branchId,
          operations: [{ kind: "edit_node", node_id: nodeId,
                         expected_revision: node.revision, patch: clean }],
        });
        state.announce("Object updated.");
        await workspace.reload();
        return true;
      } catch (err) {
        setActionError(errorText(err));
        return false;
      }
    },
    [branch, branchId, notebookId, state, workspace],
  );

  /** Add a typed, readable relationship between two existing objects. */
  const connect = useCallback(
    async (fromId: string, toId: string, relation: string) => {
      if (!branchId || fromId === toId) return;
      setActionError(null);
      try {
        await state.client.command(notebookId, {
          schema_version: 1,
          command_id: crypto.randomUUID(),
          branch_id: branchId,
          operations: [{
            kind: "connect_nodes",
            edge_id: crypto.randomUUID(),
            from_node_id: fromId,
            to_node_id: toId,
            relation,
            epistemic_status: "unknown",
          }],
        });
        state.announce(`Connected as ${relation.replace(/_/g, " ")}.`);
        await workspace.reload();
      } catch (err) {
        setActionError(errorText(err));
      }
    },
    [branchId, notebookId, state, workspace],
  );

  if (!state.sessionChecked) {
    return (
      <section className="notebook-loading" aria-live="polite">
        <div className="skeleton-line wide" />
        <p className="small muted">Checking your session…</p>
      </section>
    );
  }

  if (!state.session) {
    return (
      <section className="notebook-error">
        <h1>Sign in to open this notebook</h1>
        <p className="muted">The URL is kept; signing in returns you to this investigation.</p>
        <button type="button" className="primary" onClick={() => state.navigate("/")}>
          Go to sign in
        </button>
      </section>
    );
  }

  if (error) {
    return (
      <section className="notebook-error">
        <h1>This notebook is not available</h1>
        <p className="muted">{error}</p>
        <button type="button" onClick={() => state.navigate("/")}>Back to Home</button>
      </section>
    );
  }

  if (!model || !branch) {
    return (
      <section className="notebook-loading" aria-live="polite">
        <div className="skeleton-line wide" />
        <div className="skeleton-line" />
        <p className="small muted">
          {status.state === "loading" ? "Opening the notebook…" : "Reconnecting…"}
        </p>
      </section>
    );
  }

  const roots = childrenOf(branch, null);

  return (
    <div className={`workspace${phone ? " phone" : ""}`}>
      <header className="workspace-bar">
        <div className="workspace-title">
          <button
            type="button"
            className="quiet small"
            onClick={() => workspace.goBack()}
            disabled={!workspace.canGoBack}
          >
            Back
          </button>
          <div>
            <h1>{model.title}</h1>
            <p className="small muted" aria-live="polite">
              <span className={`status-dot${
                status.state === "live" ? "" : status.state === "denied" ? " bad" : " busy"
              }`} />{" "}
              {statusLabel(status)} · {Object.keys(branch.nodes).length} objects · seq{" "}
              {model.seq}
              {workspace.pending.length > 0
                ? ` · ${workspace.pending.length} pending`
                : ""}
            </p>
          </div>
        </div>
        <div className="row">
          {!phone && (
            <div role="group" aria-label="View">
              <button
                type="button"
                className={mode === "outline" ? "primary" : "quiet"}
                aria-pressed={mode === "outline"}
                onClick={() => workspace.setMode("outline")}
              >
                Outline
              </button>
              <button
                type="button"
                className={mode === "canvas" ? "primary" : "quiet"}
                aria-pressed={mode === "canvas"}
                onClick={() => workspace.setMode("canvas")}
              >
                Canvas
              </button>
            </div>
          )}
          <button
            type="button"
            className="quiet small"
            onClick={() => void workspace.reload()}
            disabled={workspace.syncing}
          >
            {workspace.syncing ? "Synchronising…" : "Reload"}
          </button>
          <button
            type="button"
            className="quiet small"
            aria-expanded={frontierOpen}
            aria-controls="notebook-frontier"
            onClick={() => setFrontierOpen((open) => !open)}
          >
            Frontier
          </button>
          <button
            type="button"
            className="quiet small"
            onClick={() => state.navigate("/debate")}
          >
            Debate a claim
          </button>
          <button
            type="button"
            className="quiet small"
            aria-expanded={scenarioOpen}
            aria-controls="notebook-scenario"
            onClick={() => setScenarioOpen((open) => !open)}
          >
            Scenario
          </button>
          <button
            type="button"
            className="quiet small"
            aria-expanded={forkOpen}
            onClick={() => setForkOpen((open) => !open)}
            disabled={!branchId}
          >
            Fork branch
          </button>
        </div>
      </header>

      {model.stale && (
        <p className="banner" role="status">
          Showing the last consistent snapshot. Replay is repairing continuity; your unsent
          text is kept.
        </p>
      )}
      {actionError && <p className="banner danger" role="alert">{actionError}</p>}

      {/*
        * The frontier lives *inside* the notebook as well as on its own route:
        * a question is about this branch's claims, so a reader who is already
        * looking at them should not have to leave to see what is still open.
        */}
      {frontierOpen && branchId && (
        <div id="notebook-frontier" className="notebook-frontier">
          <DiscoveryInbox
            state={state}
            notebookId={notebookId}
            branchId={branchId}
            compact
          />
        </div>
      )}

      {/* The scenario panel lives here and on its own route: a fork's arithmetic is
          about this notebook's branches, so a reader looking at them should not
          have to leave to price one. */}
      {scenarioOpen && branchId && (
        <div id="notebook-scenario" className="notebook-scenario">
          <ScenarioComparison
            state={state}
            notebookId={notebookId}
            branchId={branchId}
            onChanged={() => workspace.reload()}
          />
        </div>
      )}

      {forkOpen && (
        <form
          className="fork-form"
          onSubmit={(event) => {
            event.preventDefault();
            void forkNow(forkName);
          }}
        >
          <label className="visually-hidden" htmlFor="fork-name">Name for the new branch</label>
          <input
            id="fork-name"
            value={forkName}
            onChange={(event) => setForkName(event.target.value)}
            placeholder="Name for the new branch"
            // eslint-disable-next-line jsx-a11y/no-autofocus
            autoFocus
          />
          <button type="submit" className="primary small" disabled={forking || !forkName.trim()}>
            {forking ? "Forking…" : "Create fork"}
          </button>
          <button type="button" className="quiet small" onClick={() => setForkOpen(false)}>
            Cancel
          </button>
        </form>
      )}

      <div className="workspace-body">
        {(!phone || mode === "outline") && (
          <div className="workspace-outline">
            {Object.keys(branch.nodes).length === 0 ? (
              <div className="empty-state" aria-live="polite">
                <h2>Nothing sketched yet</h2>
                <p className="muted">
                  The topic is saved. Drafting the starting outline is a model run: it
                  proposes an editable scaffold with an assumed lens, and every unsupported
                  specific carries an uncertainty label.
                </p>
                <div className="empty-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={drafting}
                    onClick={() => void draftBlueprint()}
                  >
                    {drafting ? "Drafting…" : "Draft the starting outline"}
                  </button>
                  {activeRunId && (
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => void cancelDraft()}
                    >
                      Cancel the run
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={attaching || packetAttached}
                    onClick={() => void attachEvidence()}
                  >
                    {attaching
                      ? "Attaching…"
                      : packetAttached
                        ? "Reference material attached"
                        : "Attach reference material"}
                  </button>
                </div>
                <p className="small muted">
                  Attach first to inspect exact cited passages. Drafting without it produces
                  the same outline with no supporting quotes.
                </p>
                {draftError && <p className="banner danger" role="alert">{draftError}</p>}
                {attachError && <p className="banner danger" role="alert">{attachError}</p>}
                <p className="small muted">
                  You can keep typing and leave at any point; the draft attaches when it
                  arrives.
                </p>
              </div>
            ) : (
              <Outline
                branch={branch}
                selectedId={selectedId}
                expanded={expanded}
                onSelect={(id) => {
                  workspace.select(id);
                  setSystemWide(false);
                  setSelection([]);
                  if (phone) setSheetOpen(true);
                }}
                onToggle={workspace.toggleExpanded}
                onMove={(id, parent, before) => void move(id, parent, before)}
                onReorderHint={state.announce}
              />
            )}
            {phone && roots.length === 0 && Object.keys(branch.nodes).length > 0 && (
              <p className="empty">
                This notebook is empty. Ask for a blueprint from the command bar.
              </p>
            )}
          </div>
        )}

        {!phone && mode === "canvas" && (
          <NotebookCanvas
            state={state}
            notebookId={notebookId}
            branchId={branchId!}
            branch={branch}
            selectedId={selectedId}
            expanded={expanded}
            onSelect={workspace.select}
            onToggle={workspace.toggleExpanded}
            deviceId={identity.deviceId}
            viewId={identity.viewId}
            visibleBudget={150}
          />
        )}

        {!phone && (
          <div className="workspace-inspector">
            {branch && (
              <NodeEditor
                branch={branch}
                node={selected}
                onAdd={addNode}
                onEdit={editNode}
                onConnect={connect}
                notebookId={notebookId}
                userId={state.session?.user_id ?? ""}
                branchId={branchId ?? ""}
                outbox={outbox}
                sendCommand={sendCommand}
                onCommitted={workspace.reload}
                onConflict={openConflict}
                notebookSeq={model.seq}
                onSelectNode={selectNode}
              />
            )}
            {selected ? (
              <NodeInspector
                state={state}
                notebookId={notebookId}
                branchId={branchId!}
                branch={branch}
                node={selected}
                onSelect={workspace.select}
                onClose={() => {
                  // The Outline restores focus to this row once selection clears.
                  workspace.select(null);
                }}
                onMutated={workspace.reload}
                asSheet={false}
              />
            ) : (
              <aside className="inspector empty">
                <p>Select an object to see its evidence and open objections.</p>
              </aside>
            )}
          </div>
        )}
      </div>

      {phone && sheetOpen && selected && (
        <div className="sheet-backdrop" onClick={() => setSheetOpen(false)}>
          <div
            className="phone-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={`Details for ${selected.title}`}
            onClick={(event) => event.stopPropagation()}
          >
            {/*
             * The phone had no way to edit text at all: the sheet was a reader,
             * so "picking up the phone and writing something" was a journey the
             * product could not perform. The M3.2 clause names a phone offline
             * edit as the thing that must survive reconnection, so the editor
             * lives in the sheet, where a phone user actually is.
             */}
            {branch && (
              <div className="sheet-editor">
                <NodeEditor
                  branch={branch}
                  node={selected}
                  onAdd={addNode}
                  onEdit={editNode}
                  onConnect={connect}
                  notebookId={notebookId}
                  userId={state.session?.user_id ?? ""}
                  branchId={branchId ?? ""}
                  outbox={outbox}
                  sendCommand={sendCommand}
                  onCommitted={workspace.reload}
                  onConflict={openConflict}
                  notebookSeq={model.seq}
                  onSelectNode={selectNode}
                />
              </div>
            )}
            <NodeInspector
              state={state}
              notebookId={notebookId}
              branchId={branchId!}
              branch={branch}
              node={selected}
              onSelect={(id) => {
                workspace.select(id);
              }}
              onClose={() => {
                // Closing the sheet returns the caret to the object it came from
                // while keeping it selected: the reading position must survive,
                // and a dismissal must not strand a keyboard user on <body>.
                const from = selectedId;
                setSheetOpen(false);
                if (from) {
                  document.querySelector<HTMLElement>(`[data-node-id="${from}"]`)?.focus();
                }
              }}
              onMutated={workspace.reload}
              asSheet
              inSheet
            />
          </div>
        </div>
      )}

      <CommandBar
        state={state}
        notebookId={notebookId}
        branchId={branchId}
        branch={branch}
        selectedId={selectedId}
        selection={selectionNodes}
        edge={null}
        systemWide={systemWide}
        onSystemToggle={(value) => {
          setSystemWide(value);
          if (value) setSelection([]);
        }}
        onClearSelection={() => setSelection([])}
        onCommandQueued={(commandId, label, nodeId) =>
          workspace.onCommandQueued?.(commandId, label, nodeId)
        }
        onRefresh={workspace.reload}
      />

      {conflict && (
        <ConflictSheet
          conflict={conflict}
          busy={resolving}
          error={conflictError}
          onResolve={(decision) => void resolveNow(decision)}
          onClose={() => {
            setConflict(null);
            setConflictError(null);
          }}
        />
      )}

      {phone && selected && !sheetOpen && (
        <div className="phone-actions" role="group" aria-label="Object actions">
          <button type="button" className="primary" onClick={() => setSheetOpen(true)}>
            Open {selected.title}
          </button>
          <button type="button" onClick={() => workspace.select(null)}>
            Back to overview
          </button>
        </div>
      )}
    </div>
  );
}

function statusLabel(status: { state: string; attempt?: number }): string {
  switch (status.state) {
    case "live":
    case "recovered":
      return "Saved";
    case "loading":
      return "Opening";
    case "reconnecting":
      return "Reconnecting";
    case "denied":
      return "Unavailable";
    default:
      return "Idle";
  }
}

export type { BranchModel };
