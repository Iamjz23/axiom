/**
 * DebatePanel — the claim, the objection, the revision and the next observation,
 * presented for a person to accept or decline.
 *
 * Why all four are on one screen, in that order: an "accept revision" button that
 * showed the new wording alone would be asking a reader to accept a conclusion
 * with the argument removed. The four blocks are the argument:
 *
 * 1. **the original claim** — at its own revision, with its own status. It is
 *    rendered first and it stays rendered after a decline, because `declining
 *    preserves the original claim` is something the screen has to demonstrate
 *    rather than assert.
 * 2. **the material objection** — with its typed target and its measured `basis`.
 *    A `basis` of `assertion` or `none` is shown at full weight rather than
 *    hidden: an unbacked objection is a fact about the panel, not a defect in it.
 * 3. **the conditional revision** — the patch, and the two sentences that make it
 *    conditional: the `condition` under which it holds and the
 *    `next_observation` that would confirm or withdraw it.
 * 4. **the next observation** — separated from the revision rather than folded
 *    into it, because it is the thing a reader is being asked to *wait for*.
 *
 * The stop is rendered at the same weight as the conclusion. A debate that ended
 * because the objection was a repetition, or because a check had already run, or
 * because the budget ran out, is a result — and a panel that showed only the
 * revised claims would make every stop look like a failure to finish.
 *
 * Reachable two ways: as a route at `/debate` (primary navigation) and inside a
 * notebook as a panel, following the same rule M5.3's inbox set.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  DebateDecision,
  DebateObjection,
  DebateRecord,
  DebateTarget,
} from "../api/client";
import { ApiError } from "../api/client";
import type { AppState } from "../routes/app";
import { errorText } from "../routes/app";

/** A one-line label for a stop reason, so the trace scans without inventing words. */
const STOP_LABELS: Record<string, string> = {
  nothing_to_resolve: "Nothing to resolve: no rebuttal was offered",
  no_resolvable_target: "Stopped: the rebuttal targets nothing resolvable",
  restated_objection: "Stopped: the objection is repeated",
  check_already_run: "Stopped: that check already ran",
  cannot_alter_outcome: "Stopped: no available check could change the outcome",
  budget_exhausted: "Stopped: the debate budget is spent",
  no_revision_supplied: "Stopped: the premise failed and no replacement was supplied",
  awaiting_observation: "Waiting on one bounded test",
  outcome_redefined: "Stopped: the decision metric was redefined",
  resolved: "Resolved",
};

const TARGET_LABELS: Record<DebateTarget["kind"], string> = {
  evidence: "evidence",
  assumption: "an assumption",
  metric: "the decision metric",
  objection: "an earlier objection",
};

const stopLabel = (reason: string): string => STOP_LABELS[reason] ?? reason;

/**
 * The four target kinds, as a sentence. Exported because the panel's empty state
 * and the spec both name them: a screen that offered only "object" would hide the
 * vocabulary the state machine actually resolves against.
 */
export const REBUTTAL_TARGETS: Array<{ kind: DebateTarget["kind"]; label: string }> = [
  { kind: "evidence", label: TARGET_LABELS.evidence },
  { kind: "assumption", label: TARGET_LABELS.assumption },
  { kind: "metric", label: TARGET_LABELS.metric },
  { kind: "objection", label: TARGET_LABELS.objection },
];

export type DebatePanelProps = {
  state: AppState;
  notebookId: string;
  branchId: string;
  /** The claim under debate. Its revision is what the revision is proposed against. */
  claim: {
    node_id: string;
    revision: number;
    title: string;
    body: string;
    premise: string;
    epistemic_status: string;
  };
  /** The objections to resolve. Supplied by the caller; the panel invents none. */
  objections: DebateObjection[];
  /** The rebuttals to consider, in order. */
  rebuttals: Array<Record<string, unknown>>;
  /** True in the notebook panel: fewer columns, same facts. */
  compact?: boolean;
};

export function DebatePanel({
  state,
  notebookId,
  branchId,
  claim,
  objections,
  rebuttals,
  compact = false,
}: DebatePanelProps) {
  const [record, setRecord] = useState<DebateRecord | null>(null);
  const [decision, setDecision] = useState<DebateDecision | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const body = useMemo(
    () => ({
      schema_version: 1,
      branch_id: branchId,
      claim,
      objections,
      rebuttals,
      budget: { max_checks: 4, max_cost_microusd: 50_000 },
    }),
    [branchId, claim, objections, rebuttals],
  );

  const load = useCallback(async () => {
    if (!state.session) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await state.client.debate(notebookId, body);
      setRecord(data);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [body, notebookId, state]);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = useCallback(
    async (kind: "accept" | "decline") => {
      if (!record) return;
      setBusy(true);
      setError(null);
      try {
        const call =
          kind === "accept" ? state.client.acceptRevision : state.client.declineRevision;
        const result = await call.call(state.client, notebookId, record.debate_id, body);
        setDecision(result);
        setRecord(result.record);
        state.announce(
          kind === "accept"
            ? "Revision accepted; the claim moved to the proposed wording."
            : "Revision declined; the original claim is unchanged and the dissent is kept.",
        );
      } catch (err) {
        setError(err instanceof ApiError ? errorText(err) : String(err));
      } finally {
        setBusy(false);
      }
    },
    [body, notebookId, record, state],
  );

  if (loading) {
    return (
      <section className="debate-panel" aria-busy="true">
        <p className="muted">Resolving the objections…</p>
      </section>
    );
  }

  if (error && !record) {
    return (
      <section className="debate-panel">
        <p className="banner danger" role="alert">
          {error}
        </p>
      </section>
    );
  }

  if (!record) {
    return (
      <section className="debate-panel">
        <p className="muted">No debate is available for this claim.</p>
      </section>
    );
  }

  const revision = record.revision;
  const decided = decision?.decision ?? null;
  const material =
    record.dissent.retained.find((entry) => entry.unresolved) ??
    record.dissent.retained[0];

  return (
    <section
      className={`debate-panel${compact ? " compact" : ""}`}
      aria-label="Debate and dissent"
      data-testid="debate-panel"
    >
      {error && (
        <p className="banner danger" role="alert">
          {error}
        </p>
      )}

      <div className="debate-head">
        <h2>Debate</h2>
        <p className="small muted" data-testid="debate-stop">
          {stopLabel(record.stop_reason)} · outcome{" "}
          <strong>{record.outcome}</strong> · {record.budget.checks_run} of{" "}
          {record.budget.max_checks} checks
        </p>
      </div>

      {/* -- 1. the original claim ------------------------------------- */}
      <div className="debate-block" data-testid="debate-claim">
        <h3>Original claim, revision {record.claim.revision}</h3>
        <p>
          <strong>{record.claim.title}</strong>{" "}
          <span className="badge">{record.claim.epistemic_status}</span>
        </p>
        <p>{record.claim.body}</p>
        <p className="small muted">
          Premise under debate: {record.claim.premise}
        </p>
        {decided === "declined" && (
          <p className="small" data-testid="debate-preserved">
            Declined. This claim is unchanged; the proposal is recorded as
            rejected and the objection is still retained below.
          </p>
        )}
      </div>

      {/* -- 2. the material objection --------------------------------- */}
      <div className="debate-block" data-testid="debate-objection">
        <h3>Material objection</h3>
        {material ? (
          <>
            <p data-testid="debate-objection-statement">{material.statement}</p>
            <p className="small muted" data-testid="debate-objection-target">
              aimed at {TARGET_LABELS[material.target_kind as DebateTarget["kind"]] ??
                material.target_kind}{" "}
              <code>{material.target_ref}</code> · basis{" "}
              <strong>{material.basis}</strong>
              {material.backed ? "" : " (not backed by an admissible reference)"}
            </p>
            <p className="small">{material.reason}</p>
          </>
        ) : (
          <p className="muted" data-testid="debate-no-objection">
            The panel raised no objection that reached this debate.
          </p>
        )}
        <ul className="debate-targets small muted" data-testid="debate-targets">
          {REBUTTAL_TARGETS.map((target) => (
            <li key={target.kind}>
              A rebuttal may aim at {target.label}.
            </li>
          ))}
        </ul>
      </div>

      {/* -- 3. the conditional revision ------------------------------- */}
      <div className="debate-block" data-testid="debate-revision">
        <h3>Conditional revision</h3>
        {revision ? (
          <>
            <p>
              <strong>{revision.patch.title}</strong>{" "}
              <span className="badge">{revision.patch.epistemic_status}</span>
            </p>
            <p data-testid="debate-revision-body">{revision.patch.body}</p>
            <p className="small">
              <strong>Holds while:</strong>{" "}
              <span data-testid="debate-condition">{revision.condition}</span>
            </p>
            <p className="small muted">
              Because: {revision.because_objection}
            </p>
            {revision.supporting_refs.length > 0 && (
              <p className="small muted">
                Stands on: {revision.supporting_refs.join(", ")}
              </p>
            )}
          </>
        ) : (
          <p className="muted" data-testid="debate-no-revision">
            No revision was offered. The debate concluded {record.outcome} with{" "}
            {stopLabel(record.stop_reason).toLowerCase()}, so there is nothing to
            accept and nothing to decline.
          </p>
        )}
      </div>

      {/* -- 4. the next observation ----------------------------------- */}
      <div className="debate-block" data-testid="debate-next-observation">
        <h3>Next observation</h3>
        {revision ? (
          <p data-testid="debate-observation">{revision.next_observation}</p>
        ) : (
          <p className="muted">
            No observation is outstanding: the debate stopped before one was
            needed.
          </p>
        )}
        {record.state === "awaiting_check" && (
          <p className="small" data-testid="debate-bounded-test">
            One bounded test is outstanding.{" "}
            {record.turns
              .filter((turn) => turn.status === "awaiting" && turn.check)
              .map((turn) => (
                <span key={turn.rebuttal_id}>
                  {turn.check!.statement} — stop when:{" "}
                  {turn.check!.bound.stop_condition} (at most{" "}
                  {turn.check!.bound.max_attempts} attempt
                  {turn.check!.bound.max_attempts === 1 ? "" : "s"},{" "}
                  {turn.check!.bound.max_hours}h).
                </span>
              ))}
          </p>
        )}
      </div>

      {/* -- the decision ---------------------------------------------- */}
      <div className="debate-actions">
        <button
          type="button"
          disabled={!revision || busy || decided === "accepted"}
          onClick={() => void decide("accept")}
          data-testid="debate-accept"
        >
          Accept revision
        </button>
        <button
          type="button"
          disabled={!revision || busy || decided === "declined"}
          onClick={() => void decide("decline")}
          data-testid="debate-decline"
        >
          Decline and keep the claim
        </button>
        {decided && (
          <span className="small muted" data-testid="debate-decision">
            {decided === "accepted"
              ? "Accepted. The claim now carries the proposed wording."
              : "Declined. The original claim and its history are unchanged."}
          </span>
        )}
      </div>

      {/* -- the dissent, and what the machine did not reach ------------ */}
      <div className="debate-block" data-testid="debate-dissent">
        <h3>Dissent retained ({record.dissent.retained_count})</h3>
        <ul>
          {record.dissent.retained.map((entry) => (
            <li key={entry.objection_id} data-disposition={entry.disposition}>
              <span className="badge">{entry.disposition}</span> {entry.statement}{" "}
              <span className="small muted">
                ({entry.unresolved ? "still standing" : "answered"}: {entry.reason})
              </span>
            </li>
          ))}
        </ul>
        {record.unconsidered.length > 0 && (
          <p className="small muted" data-testid="debate-unconsidered">
            Not reached before the stop: {record.unconsidered.join(", ")}.
          </p>
        )}
      </div>

      <details className="debate-turns">
        <summary>What the machine did, turn by turn</summary>
        <table>
          <caption className="visually-hidden">Debate turns</caption>
          <thead>
            <tr>
              <th scope="col">Objection</th>
              <th scope="col">Target</th>
              <th scope="col">Status</th>
              <th scope="col">Why</th>
            </tr>
          </thead>
          <tbody>
            {record.turns.map((turn) => (
              <tr key={turn.rebuttal_id} data-status={turn.status}>
                <th scope="row">{turn.objection_id}</th>
                <td>
                  {turn.target_kind ?? "—"}
                  {turn.target_ref ? ` ${turn.target_ref}` : ""}
                </td>
                <td>{turn.disposition ?? turn.stop_reason ?? turn.status}</td>
                <td className="small">{turn.because}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
