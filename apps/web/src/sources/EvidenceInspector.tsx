/**
 * Evidence inspector: one claim revision, every link it rests on, and the four
 * facts a reader needs before believing it.
 *
 * The product rule this component exists to enforce: a quote is never shown
 * without its address, its scope, and the kind of statement it is. A source
 * saying "X happened" is not this system observing X, and two outlets carrying one
 * wire story are not two corroborations — both are stated on screen, in words,
 * rather than left for the reader to infer from a count.
 *
 * It renders the payload from `GET /nodes/:id/evidence`; every number it shows is
 * the server's number, so the interface cannot drift from the mechanism that
 * computed it.
 */
import { useEffect, useState } from "react";
import type { ApiError } from "../api/client";
import type { AppState } from "../routes/app";
import { errorText } from "../routes/app";

type LocalCheck = {
  method: string;
  checked_at: string;
  result: "confirmed" | "not_confirmed";
  artifact?: string | null;
};

type Lineage = {
  group_id: string;
  kind: "same_source" | "declared_mirror" | "syndicated_text" | "same_origin_address";
  relation: "origin" | "mirror";
  shares_origin_with: string[];
  independent: boolean;
  origin: { source_id: string; title: string; basis: string } | null;
};

type Citation = {
  passage_id: string;
  stance: "supports" | "contradicts" | "context";
  status: "resolved" | "unavailable";
  quote?: string | null;
  locator?: { kind: string; first?: number; last?: number; page?: number };
  span?: { char_start: number; char_end: number; slice_matches_quote: boolean };
  source?: {
    source_id: string;
    revision: number;
    title: string;
    origin: string;
    rights: string;
    synthetic: boolean;
    jurisdiction: string | null;
    scope: Record<string, unknown>;
    published_at: string | null;
    lifecycle: string;
    superseded_by: number | null;
  };
  observation: { kind: "reported" | "verified_local"; local_check: LocalCheck | null };
  lineage?: Lineage | null;
  scope_note?: string | null;
  reason?: string;
  explanation?: string;
  warning?: string;
};

type ProposedEdit = {
  passage_id: string;
  stance: string;
  kind: "re_anchor" | "re_verify" | "re_review";
  reason: string;
  to_revision?: number;
  to_passage_id?: string;
  to_quote?: string;
  match?: string;
};

export type EvidenceView = {
  target: {
    node_id: string;
    revision: number;
    title: string;
    body: string;
    node_type: string;
    epistemic_status: string;
    protection: { protected: boolean; reason: string; note: string } | null;
  };
  citations: Citation[];
  stance_summary: Record<string, number>;
  grounding: {
    lineage: {
      groups: Array<{ group_id: string; kind: string; shares_origin: boolean;
                      members: Array<{ source_id: string; title: string; origin: string }>;
                      origin: { title: string; basis: string } | null }>;
      mirrors: Array<{ passage_id: string; stance: string }>;
      independent: Record<string, number>;
      notes: string[];
    };
    scope: { jurisdictions: string[]; mixed: boolean; notes: string[] };
    epistemic: {
      claim_status: string;
      reported_links: number;
      verified_local_links: number;
      promotion_detected: boolean;
      note: string | null;
    };
    dissent: { contradicting: number; mirrored: number; unavailable: number;
               preserved: boolean; notes: string[] };
    proposed_edits: ProposedEdit[];
    integrity: {
      links: number; resolved: number; offsets_verified: number;
      offset_refused: number; ids_rejected: number;
    };
  };
};

const STANCE_LABEL: Record<string, string> = {
  supports: "supports",
  contradicts: "contradicts",
  context: "background",
};

const LIFECYCLE_NOTE: Record<string, string> = {
  superseded: "this revision has been replaced; a newer one exists",
  unavailable: "the original cannot currently be reached; this is our capture",
};

export function EvidenceInspector({ state, notebookId, branchId, nodeId }: {
  state: AppState;
  notebookId: string;
  branchId: string;
  nodeId: string;
}) {
  const [view, setView] = useState<EvidenceView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setView(null);
    setError(null);
    state.client
      .evidence(notebookId, nodeId, branchId)
      .then((payload) => {
        if (!cancelled) setView(payload as unknown as EvidenceView);
      })
      .catch((err) => {
        if (!cancelled) setError(errorText(err as ApiError));
      });
    return () => {
      cancelled = true;
    };
  }, [branchId, nodeId, state.client, notebookId]);

  if (error) return <p className="banner danger" role="alert">{error}</p>;
  if (!view) return <p className="small muted">Resolving passages…</p>;

  const { grounding, citations } = view;
  if (citations.length === 0) {
    return (
      <p className="empty">
        This object has no citation. An unsettled proposition is allowed to stand without
        support, and it stays marked as such.
      </p>
    );
  }

  return (
    <div className="stack evidence-inspector">
      {view.target.protection?.protected && (
        <p className="banner" role="note" data-testid="protection">
          <strong>Local-only note.</strong> {view.target.protection.reason}. It is not
          exported and no automated writer may change it.
        </p>
      )}

      {/* The promotion warning is the one that must never be silent: the status
          claims an observation the links do not contain. */}
      {grounding.epistemic.promotion_detected && (
        <p className="banner danger" role="alert" data-testid="promotion-warning">
          <strong>Status claims more than the evidence holds.</strong>{" "}
          {grounding.epistemic.note}
        </p>
      )}

      {grounding.lineage.notes.length > 0 && (
        <p className="banner" role="note" data-testid="lineage-note">
          {grounding.lineage.notes.join(" ")}
        </p>
      )}

      {grounding.scope.mixed && (
        <p className="banner" role="note" data-testid="scope-note">
          {grounding.scope.notes.join(" ")}
        </p>
      )}

      <dl className="grounding-summary">
        <div>
          <dt>Independent support</dt>
          <dd data-testid="independent-supports">
            {grounding.lineage.independent.supports ?? 0}
            <span className="small muted">
              {" "}of {view.stance_summary.supports ?? 0} link
              {(view.stance_summary.supports ?? 0) === 1 ? "" : "s"}
            </span>
          </dd>
        </div>
        <div>
          <dt>Dissent</dt>
          <dd data-testid="dissent-count">
            {grounding.dissent.contradicting}
            {grounding.dissent.mirrored > 0 && (
              <span className="small muted">
                {" "}({grounding.dissent.mirrored} itself a mirror)
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt>Offsets verified</dt>
          <dd data-testid="offsets-verified">
            {grounding.integrity.offsets_verified}/{grounding.integrity.links}
          </dd>
        </div>
      </dl>

      {grounding.dissent.notes.length > 0 && (
        <p className="small muted" data-testid="dissent-note">
          {grounding.dissent.notes.join(" ")}
        </p>
      )}

      {grounding.proposed_edits.length > 0 && (
        <section aria-label="Proposed edits" data-testid="proposed-edits">
          <h3>Edits proposed by the source change</h3>
          {grounding.proposed_edits.map((edit) => (
            <article className="card proposal" key={`${edit.passage_id}-${edit.kind}`}>
              <p className="spread">
                <span className={`tag ${edit.stance}`}>{STANCE_LABEL[edit.stance]}</span>
                <span className="tag unknown">{edit.kind.replaceAll("_", " ")}</span>
              </p>
              <p className="small">{edit.reason}</p>
              {edit.kind === "re_anchor" && edit.to_revision !== undefined && (
                <p className="small mono">
                  re-anchor to revision {edit.to_revision}
                  {edit.match ? ` · ${edit.match} match` : ""}
                </p>
              )}
            </article>
          ))}
        </section>
      )}

      {citations.map((citation) => (
        <article
          key={`${citation.passage_id}-${citation.stance}`}
          className="card passage"
          data-testid="citation"
        >
          <p className="spread">
            <span className={`tag ${citation.stance}`}>
              {STANCE_LABEL[citation.stance] ?? citation.stance}
            </span>
            <span className="row">
              <span
                className={`tag ${citation.observation.kind === "verified_local"
                  ? "verified_observation" : "unknown"}`}
                data-testid="observation-kind"
              >
                {citation.observation.kind === "verified_local"
                  ? "verified local observation" : "reported by a source"}
              </span>
              {citation.status !== "resolved" && (
                <span className="tag unknown">{citation.reason ?? "unavailable"}</span>
              )}
            </span>
          </p>

          {citation.status !== "resolved" ? (
            <p className="small muted">
              {citation.explanation ?? "This passage cannot be shown."}
              {" "}Its absence is visible rather than silently dropped.
            </p>
          ) : (
            <>
              <blockquote>{citation.quote}</blockquote>
              <p className="small muted mono">
                {citation.locator?.kind === "line_range"
                  ? `lines ${citation.locator.first}–${citation.locator.last}`
                  : citation.locator?.kind === "line_range_with_section"
                    ? `lines ${citation.locator.first}–${citation.locator.last}`
                    : citation.locator?.kind === "page" && citation.locator.page
                      ? `page ${citation.locator.page}`
                      : citation.locator?.kind ?? "locator"}
                {citation.span && (
                  <> · chars {citation.span.char_start}–{citation.span.char_end}</>
                )}
                {" · "}{citation.source?.rights}
                {citation.source?.revision !== undefined
                  && <> · rev {citation.source.revision}</>}
              </p>
              {citation.scope_note && (
                <p className="small" data-testid="scope-line">{citation.scope_note}</p>
              )}
              {citation.source?.jurisdiction && (
                <p className="small muted" data-testid="jurisdiction">
                  Jurisdiction: {citation.source.jurisdiction}
                </p>
              )}
              {citation.observation.kind === "verified_local"
                && citation.observation.local_check && (
                <p className="small" data-testid="local-check">
                  Locally checked: {citation.observation.local_check.method} on{" "}
                  {citation.observation.local_check.checked_at.slice(0, 10)} —{" "}
                  {citation.observation.local_check.result.replaceAll("_", " ")}
                </p>
              )}
              {citation.lineage && !citation.lineage.independent && (
                <p className="small banner" data-testid="mirror-note">
                  Shares an origin with{" "}
                  {citation.lineage.shares_origin_with.length} other passage
                  {citation.lineage.shares_origin_with.length === 1 ? "" : "s"}
                  {citation.lineage.origin
                    ? ` («${citation.lineage.origin.title}»)` : ""}
                  {" "}— it corroborates this claim less than its presence suggests.
                </p>
              )}
              {citation.source?.lifecycle && LIFECYCLE_NOTE[citation.source.lifecycle] && (
                <p className="small muted">
                  {LIFECYCLE_NOTE[citation.source.lifecycle]}
                  {citation.source.superseded_by
                    ? ` (revision ${citation.source.superseded_by})` : ""}
                </p>
              )}
              {citation.warning === "source_unavailable" && (
                <p className="small muted">{citation.explanation}</p>
              )}
            </>
          )}
        </article>
      ))}
    </div>
  );
}
