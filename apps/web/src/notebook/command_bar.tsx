/**
 * The command bar: every action states its scope before it runs.
 *
 * Scope grammar (plan §"Resolve a selection before starting an operation"):
 * one node, a set of nodes, a relationship, or the whole system. Free text
 * inherits the same scope. The composer shows the target before submission.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Edge, Node } from "../api/generated";
import type { AppState } from "../routes/app";
import { errorText } from "../routes/app";
import type { BranchModel } from "../sync/model";
import { openProposals } from "../sync/model";

export type ScopeKind = "node" | "set" | "edge" | "system" | "empty";

export type ScopeTarget = {
  kind: ScopeKind;
  primary: Node | null;
  nodes: Node[];
  edge: Edge | null;
};

export type ContextAction = "explain" | "challenge" | "compare" | "connect" | "system" | "ask";

export const ACTION_LABELS: Record<ContextAction, string> = {
  explain: "Explain",
  challenge: "Challenge",
  compare: "Compare",
  connect: "Connect",
  system: "Whole system",
  ask: "Ask",
};

export function scopeOf(options: {
  selected: Node | null;
  selection: Node[];
  edge: Edge | null;
  systemWide: boolean;
}): ScopeTarget {
  if (options.systemWide) {
    return { kind: "system", primary: null, nodes: [], edge: null };
  }
  if (options.edge) {
    return { kind: "edge", primary: null, nodes: [], edge: options.edge };
  }
  if (options.selection.length > 1) {
    return { kind: "set", primary: options.selection[0] ?? null, nodes: options.selection, edge: null };
  }
  if (options.selected) {
    return { kind: "node", primary: options.selected, nodes: [options.selected], edge: null };
  }
  return { kind: "empty", primary: null, nodes: [], edge: null };
}

/** Which actions are available, and the honest reason when they are not. */
export function actionsFor(scope: ScopeTarget): { action: ContextAction; enabled: boolean; reason?: string }[] {
  if (scope.kind === "empty") {
    return [
      { action: "explain", enabled: false, reason: "Choose a target or the whole system." },
      { action: "challenge", enabled: false, reason: "Choose a claim to challenge." },
      { action: "compare", enabled: false, reason: "Choose two or more objects." },
      { action: "connect", enabled: false, reason: "Choose two endpoints." },
      { action: "system", enabled: true },
      { action: "ask", enabled: false, reason: "Choose a target first." },
    ];
  }
  if (scope.kind === "system") {
    return [
      { action: "system", enabled: true },
      { action: "ask", enabled: true },
      { action: "explain", enabled: false, reason: "Explain needs one object." },
      { action: "challenge", enabled: false, reason: "Challenge needs one claim." },
      { action: "compare", enabled: false, reason: "Compare needs comparable objects." },
      { action: "connect", enabled: false, reason: "Connect needs two endpoints." },
    ];
  }
  if (scope.kind === "edge") {
    return [
      { action: "explain", enabled: true },
      { action: "challenge", enabled: true },
      { action: "ask", enabled: true },
      { action: "compare", enabled: false, reason: "A relationship is not a comparison set." },
      { action: "connect", enabled: false, reason: "This relationship already exists." },
      { action: "system", enabled: true },
    ];
  }
  if (scope.kind === "set") {
    const comparable = scope.nodes.length >= 2;
    return [
      { action: "compare", enabled: comparable },
      { action: "ask", enabled: true },
      { action: "connect", enabled: comparable, reason: comparable ? undefined : "Two endpoints required." },
      { action: "challenge", enabled: false, reason: "Challenge one claim at a time." },
      { action: "explain", enabled: false, reason: "Explain targets a single object." },
      { action: "system", enabled: true },
    ];
  }
  return [
    { action: "explain", enabled: true },
    { action: "challenge", enabled: true },
    { action: "ask", enabled: true },
    { action: "compare", enabled: false, reason: "Select a second object to compare." },
    { action: "connect", enabled: false, reason: "Select a second endpoint to connect." },
    { action: "system", enabled: true },
  ];
}

export function describeScope(scope: ScopeTarget, branch: BranchModel | null): string {
  if (scope.kind === "empty") return "Choose a target";
  if (scope.kind === "system") return branch ? `Whole system · ${branch.name}` : "Whole system";
  if (scope.kind === "edge" && scope.edge) {
    const from = branch?.nodes[scope.edge.from_node_id]?.title ?? scope.edge.from_node_id;
    const to = branch?.nodes[scope.edge.to_node_id]?.title ?? scope.edge.to_node_id;
    return `${from} → ${scope.edge.relation.replaceAll("_", " ")} → ${to}`;
  }
  if (scope.kind === "set") return `${scope.nodes.length} objects selected`;
  return scope.primary?.title ?? "One object";
}

type Props = {
  state: AppState;
  notebookId: string;
  branchId: string | null;
  branch: BranchModel | null;
  selectedId: string | null;
  selection: Node[];
  edge: Edge | null;
  systemWide: boolean;
  onSystemToggle: (value: boolean) => void;
  onClearSelection: () => void;
  onCommandQueued: (commandId: string, label: string, nodeId: string | null) => void;
  onRefresh: () => Promise<void>;
};

export function CommandBar(props: Props) {
  const { state, branch } = props;
  const scope = useMemo(
    () =>
      scopeOf({
        selected: props.selectedId && branch ? branch.nodes[props.selectedId] ?? null : null,
        selection: props.selection,
        edge: props.edge,
        systemWide: props.systemWide,
      }),
    [branch, props.edge, props.selectedId, props.selection, props.systemWide],
  );
  const actions = useMemo(() => actionsFor(scope), [scope]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setMessage(null);
    setError(null);
  }, [scope.kind, scope.primary?.node_id, scope.edge?.edge_id]);

  const openProposalCount = branch ? openProposals(branch, scope.primary?.node_id).length : 0;

  const dispatch = useCallback(
    async (action: ContextAction) => {
      if (!branch || !props.branchId) {
        setError("Open a notebook before asking.");
        return;
      }
      const entry = actions.find((item) => item.action === action);
      if (!entry || !entry.enabled) {
        setError(entry?.reason ?? "That action is unavailable for this scope.");
        return;
      }
      setBusy(action);
      setError(null);
      const commandId = crypto.randomUUID();
      const nodeIds =
        scope.kind === "node" && scope.primary
          ? [scope.primary.node_id]
          : scope.kind === "set"
            ? scope.nodes.map((n) => n.node_id)
            : scope.kind === "edge" && scope.edge
              ? [scope.edge.from_node_id, scope.edge.to_node_id]
              : [];
      try {
        const body = {
          schema_version: 1 as const,
          command_id: commandId,
          branch_id: props.branchId,
          selected_node_ids: nodeIds,
          scope_kind: scope.kind,
          action,
          ...(question.trim() ? { user_text: question.trim() } : {}),
        };
        await state.client.startRun(props.notebookId, body);
        props.onCommandQueued(commandId, `${ACTION_LABELS[action]} · ${describeScope(scope, branch)}`,
          scope.primary?.node_id ?? null);
        setMessage(
          `${ACTION_LABELS[action]} started for ${describeScope(scope, branch)}. ` +
            "The answer will attach to this target.",
        );
        setQuestion("");
        state.announce(`${ACTION_LABELS[action]} started.`);
        await props.onRefresh();
      } catch (err) {
        setError(errorText(err));
      } finally {
        setBusy(null);
      }
    },
    [actions, branch, props, question, scope, state],
  );

  return (
    <section className="command-bar" aria-label="Ask about the selected object">
      <div className="scope-line">
        <span className="tag scope">Scope</span>
        <strong data-testid="scope-label">{describeScope(scope, branch)}</strong>
        {scope.kind === "set" && (
          <button
            type="button"
            className="quiet small"
            onClick={props.onClearSelection}
            aria-label="Clear the multi-object selection"
          >
            Clear
          </button>
        )}
        {props.systemWide && (
          <button type="button" className="quiet small" onClick={() => props.onSystemToggle(false)}>
            Leave system scope
          </button>
        )}
      </div>
      <div className="actions" role="group" aria-label="Actions for this scope">
        {actions.map(({ action, enabled, reason }) => (
          <button
            key={action}
            type="button"
            className={action === "ask" ? "primary" : ""}
            disabled={!enabled || busy !== null}
            title={enabled ? undefined : reason}
            aria-describedby={enabled ? undefined : `reason-${action}`}
            onClick={() => {
              if (action === "system") {
                props.onSystemToggle(true);
                return;
              }
              if (action === "ask") {
                composerRef.current?.focus();
                return;
              }
              void dispatch(action);
            }}
          >
            {busy === action ? "Working…" : ACTION_LABELS[action]}
          </button>
        ))}
      </div>
      {actions.filter((a) => !a.enabled && a.reason).map((a) => (
        <span key={a.action} id={`reason-${a.action}`} className="visually-hidden">
          {ACTION_LABELS[a.action]} unavailable: {a.reason}
        </span>
      ))}
      <div className="composer">
        <label className="visually-hidden" htmlFor="context-question">
          Ask about {describeScope(scope, branch)}
        </label>
        <textarea
          id="context-question"
          ref={composerRef}
          rows={2}
          value={question}
          placeholder={
            scope.kind === "empty"
              ? "Choose a target or the whole system"
              : `Ask about ${describeScope(scope, branch)} — for example “What breaks here?”`
          }
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void dispatch("ask");
            }
          }}
        />
        <button
          type="button"
          className="primary"
          disabled={!question.trim() || busy !== null || scope.kind === "empty"}
          onClick={() => void dispatch("ask")}
        >
          Ask
        </button>
      </div>
      {openProposalCount > 0 && (
        <p className="small muted" data-testid="open-proposals">
          {openProposalCount} open {openProposalCount === 1 ? "proposal" : "proposals"} on this
          object — review before accepting.
        </p>
      )}
      {message && (
        <p className="banner info" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="banner danger" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
