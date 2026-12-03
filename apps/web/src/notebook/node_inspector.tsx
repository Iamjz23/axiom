/**
 * Node inspector: the focused object, its neighbours and its open proposals.
 *
 * One component serves the desktop side panel and the phone sheet. It never
 * rewrites human text: an accepted proposal is a new revision, and an open one
 * shows old text, proposed text, evidence and the three safe actions.
 */
import { useEffect, useRef, useState } from "react";
import type { ApiError } from "../api/client";
import type { Edge, Node, Proposal } from "../api/generated";
import type { AppState } from "../routes/app";
import { errorText } from "../routes/app";
import {
  ancestors, childrenOf, edgesFor, neighbours, openProposals, type BranchModel,
} from "../sync/model";
import { History } from "./history";

type Props = {
  state: AppState;
  notebookId: string;
  branchId: string;
  branch: BranchModel;
  node: Node;
  onSelect: (nodeId: string) => void;
  onClose: () => void;
  onMutated: () => Promise<void>;
  asSheet: boolean;
  /**
   * Rendered inside a sheet that is already a modal dialog. The panel must not
   * declare a second `role="dialog"`: nested modals are ambiguous to assistive
   * technology, and the outer one owns the label and the focus.
   */
  inSheet?: boolean;
};

const STATUS_LABEL: Record<string, string> = {
  verified_observation: "verified observation",
  sourced_report: "sourced report",
  inference: "inference",
  assumption: "assumption",
  hypothesis: "hypothesis",
  unknown: "unknown",
};

export function NodeInspector(props: Props) {
  const { state, branch, node, asSheet } = props;
  const [tab, setTab] = useState<"object" | "evidence" | "history" | "proposals">("object");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const proposals = openProposals(branch, node.node_id);
  const links = edgesFor(branch, node.node_id);
  const kids = childrenOf(branch, node.node_id);
  const near = neighbours(branch, node.node_id);
  const path = [...ancestors(branch, node.node_id), node];

  // Focus enters the panel when it opens — once per object, not once per render.
  // Re-running on a re-render would steal focus back after the workspace has
  // already returned it to the outline row, which is a lost-caret bug.
  const focusedFor = useRef<string | null>(null);
  useEffect(() => {
    if (focusedFor.current === node.node_id) return;
    focusedFor.current = node.node_id;
    closeRef.current?.focus();
  }, [node.node_id]);

  useEffect(() => {
    setTab(proposals.length > 0 ? "proposals" : "object");
    setError(null);
  }, [node.node_id, proposals.length]);

  /**
   * Remove one relationship. This is the outline-reachable equivalent of selecting
   * an edge on the canvas and pressing Delete, so the canvas has no graph-only
   * destructive action.
   */
  async function removeEdge(edge: Edge) {
    setBusy(edge.edge_id);
    setError(null);
    try {
      await props.state.client.command(props.notebookId, {
        schema_version: 1,
        command_id: crypto.randomUUID(),
        branch_id: props.branchId,
        operations: [{
          kind: "remove_edge",
          edge_id: edge.edge_id,
          // Removal is revision-checked; the edge's own revision is the precondition.
          expected_revision: edge.revision,
        }],
      });
      await props.onMutated();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function decide(proposal: Proposal, accept: boolean) {
    setBusy(proposal.proposal_id);
    setError(null);
    try {
      await state.client.command(props.notebookId, {
        schema_version: 1,
        command_id: crypto.randomUUID(),
        branch_id: props.branchId,
        operations: [{
          kind: accept ? "accept_proposal" : "reject_proposal",
          proposal_id: proposal.proposal_id,
          expected_revision: proposal.revision,
        }],
      });
      state.announce(accept ? "Revision accepted." : "Proposal rejected; the original stands.");
      await props.onMutated();
    } catch (err) {
      const api = err as ApiError;
      setError(
        api.code === "revision_conflict"
          ? "This target changed after the proposal was written. Compare, then ask again."
          : errorText(err),
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <aside
      className={`inspector${asSheet ? " as-sheet" : ""}`}
      aria-label={`Details for ${node.title}`}
      role={props.inSheet ? undefined : asSheet ? "dialog" : "complementary"}
      aria-modal={props.inSheet ? undefined : asSheet ? true : undefined}
    >
      <header className="inspector-head">
        <div>
          <p className="small muted">
            {path.slice(0, -1).map((n) => n.title).join(" / ") || "Root"}
          </p>
          <h2>{node.title}</h2>
          <p className="small muted">
            {node.node_type} · <span className={`tag ${node.epistemic_status}`}>
              {STATUS_LABEL[node.epistemic_status] ?? node.epistemic_status}
            </span>{" "}
            · revision {node.revision}
          </p>
        </div>
        <button ref={closeRef} type="button" className="quiet" onClick={props.onClose}>
          Close
        </button>
      </header>

      <div className="tabs" role="tablist" aria-label="Inspector sections">
        {(["object", "evidence", "history", "proposals"] as const).map((name) => (
          <button
            key={name}
            role="tab"
            type="button"
            id={`tab-${name}`}
            aria-selected={tab === name}
            aria-controls={`panel-${name}`}
            className={tab === name ? "primary" : "quiet"}
            onClick={() => setTab(name)}
          >
            {name === "object" ? "Object"
              : name === "evidence" ? "Evidence"
              : name === "history" ? "History"
              : `Proposals (${proposals.length})`}
          </button>
        ))}
      </div>

      {error && <p className="banner danger" role="alert">{error}</p>}

      {tab === "object" && (
        <section id="panel-object" role="tabpanel" aria-labelledby="tab-object" className="stack">
          <p className="body-text">{node.body || "No body text on this object."}</p>
          {node.citations.length > 0 && (
            <p className="small muted">
              {node.citations.length} citation{node.citations.length === 1 ? "" : "s"} —
              open Evidence to read the exact passages.
            </p>
          )}
          {kids.length > 0 && (
            <div>
              <h3>Contains</h3>
              <ul className="link-list">
                {kids.map((kid) => (
                  <li key={kid.node_id}>
                    <button type="button" className="quiet" onClick={() => props.onSelect(kid.node_id)}>
                      {kid.title}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {links.length > 0 && (
            <div>
              <h3>Relationships</h3>
              <ul className="link-list" aria-label="Relationships">
                {links.map((edge) => (
                  <li key={edge.edge_id}>
                    <span className="mono small">{edgeSourceTitle(branch, edge, node)}</span>{" "}
                    <strong>{edge.relation.replaceAll("_", " ")}</strong>{" "}
                    <span className="mono small">{edgeTargetTitle(branch, edge, node)}</span>{" "}
                    <span className={`tag ${edge.epistemic_status}`}>
                      {STATUS_LABEL[edge.epistemic_status] ?? edge.epistemic_status}
                    </span>{" "}
                    {/* Removal is reachable here, from the outline, with the keyboard.
                        Without this the only way to delete a relationship was selecting
                        an edge on the canvas and pressing Delete — a graph-only action,
                        which the M1.6 gate says must fail the build. */}
                    <button
                      type="button"
                      className="quiet small"
                      aria-label={`Remove the ${edge.relation.replaceAll("_", " ")} relationship`}
                      disabled={busy !== null}
                      onClick={() => void removeEdge(edge)}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {near.length > 0 && (
            <div>
              <h3>One hop away</h3>
              <ul className="link-list">
                {near.map((n) => (
                  <li key={n.node_id}>
                    <button type="button" className="quiet" onClick={() => props.onSelect(n.node_id)}>
                      {n.title}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {tab === "evidence" && (
        <section id="panel-evidence" role="tabpanel" aria-labelledby="tab-evidence">
          <EvidenceList
            state={state}
            notebookId={props.notebookId}
            branchId={props.branchId}
            node={node}
          />
        </section>
      )}

      {tab === "history" && (
        <section id="panel-history" role="tabpanel" aria-labelledby="tab-history">
          <History
            state={state}
            notebookId={props.notebookId}
            branchId={props.branchId}
            nodeId={node.node_id}
            onMutated={props.onMutated}
          />
        </section>
      )}

      {tab === "proposals" && (
        <section id="panel-proposals" role="tabpanel" aria-labelledby="tab-proposals" className="stack">
          {proposals.length === 0 ? (
            <p className="empty">No open proposals on this object.</p>
          ) : (
            proposals.map((proposal) => (
              <article key={proposal.proposal_id} className="card proposal">
                <p className="small muted">
                  Proposed by {proposal.actor_kind} against revision {proposal.target_revision}
                  {proposal.actor_kind === "worker" ? " — review before accepting" : ""}
                </p>
                <h3>Proposed change</h3>
                {proposal.patch.title && (
                  <p><strong>Title:</strong> {proposal.patch.title}</p>
                )}
                {proposal.patch.body && (
                  <p className="body-text">{proposal.patch.body}</p>
                )}
                {proposal.patch.epistemic_status && (
                  <p className="small">
                    Status becomes{" "}
                    <span className={`tag ${proposal.patch.epistemic_status}`}>
                      {STATUS_LABEL[proposal.patch.epistemic_status]}
                    </span>
                  </p>
                )}
                <h4>Why</h4>
                <p className="small">{proposal.rationale}</p>
                <h4>Current text</h4>
                <p className="small muted body-text">
                  {node.body || "(empty)"}
                </p>
                <div className="row">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy !== null}
                    onClick={() => void decide(proposal, true)}
                  >
                    {busy === proposal.proposal_id ? "Applying…" : "Accept"}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void decide(proposal, false)}
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    className="quiet"
                    onClick={() => props.onSelect(node.node_id)}
                  >
                    Keep original
                  </button>
                </div>
              </article>
            ))
          )}
        </section>
      )}
    </aside>
  );
}

function edgeSourceTitle(branch: BranchModel, edge: Edge, current: Node): string {
  const from = branch.nodes[edge.from_node_id]?.title ?? "(unknown)";
  return edge.from_node_id === current.node_id ? from : from;
}

function edgeTargetTitle(branch: BranchModel, edge: Edge, current: Node): string {
  const to = branch.nodes[edge.to_node_id]?.title ?? "(unknown)";
  return edge.to_node_id === current.node_id ? to : to;
}

type EvidenceProps = {
  state: AppState;
  notebookId: string;
  branchId: string;
  node: Node;
};

type ResolvedCitation = {
  passage_id: string;
  stance: "supports" | "contradicts" | "context";
  status: string;
  quote: string | null;
  locator?: { kind: string; first?: number; last?: number };
  source?: { title: string; origin: string; rights: string; synthetic: boolean; revision: number };
};

function EvidenceList({ state, notebookId, branchId, node }: EvidenceProps) {
  const [citations, setCitations] = useState<ResolvedCitation[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCitations(null);
    setError(null);
    state.client
      .evidence(notebookId, node.node_id, branchId)
      .then((view) => {
        if (!cancelled) setCitations(view.citations as ResolvedCitation[]);
      })
      .catch((err) => {
        if (!cancelled) setError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [branchId, node.node_id, state.client, notebookId]);

  if (error) return <p className="banner danger" role="alert">{error}</p>;
  if (!citations) return <p className="small muted">Resolving passages…</p>;
  if (citations.length === 0) {
    return (
      <p className="empty">
        This object has no citation. An unsettled proposition is allowed to stand without
        support, and it stays marked as such.
      </p>
    );
  }
  return (
    <div className="stack">
      {citations.map((citation) => (
        <article key={`${citation.passage_id}-${citation.stance}`} className="card passage">
          <p className="spread">
            <span className={`tag ${citation.stance}`}>{citation.stance}</span>
            {citation.status !== "resolved" ? (
              <span className="tag unknown">unavailable</span>
            ) : (
              <span className="small muted">
                {citation.source?.title} · rev {citation.source?.revision}
                {citation.source?.synthetic ? " · synthetic" : ""}
              </span>
            )}
          </p>
          {citation.quote ? (
            <>
              <blockquote>{citation.quote}</blockquote>
              <p className="small muted mono">
                {citation.locator?.kind === "line_range"
                  ? `lines ${citation.locator.first}–${citation.locator.last}`
                  : citation.locator?.kind ?? "locator"}
                {" · "}
                {citation.source?.rights}
              </p>
            </>
          ) : (
            <p className="small muted">
              This passage cannot be shown under current rights. Its absence is visible rather
              than silently dropped.
            </p>
          )}
        </article>
      ))}
    </div>
  );
}
