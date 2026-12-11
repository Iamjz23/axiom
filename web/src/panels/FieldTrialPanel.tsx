import { useEffect, useState } from "react";
import { api, type Trial } from "../api/client";
import { useBlueprint } from "../state/blueprint";
import { TrialMeasurementForm } from "./TrialMeasurementForm";
import { HISTORICAL_LABEL, historicalOnly, isHistoricalEntry, observationHeading } from "../domain/trialEvidence";
import {
  AMENDABLE_FIELDS,
  amendedAfterDataNote,
  amendedFieldLabels,
  amendmentWarning,
  amendmentLine,
  amendmentProblem,
  preregisteredOnUnverified,
  runStatusLabel,
} from "../domain/trialAmendments";

type RunOption = { id: string; created_at: string; metric: string };
type TrialObservationStatus =
  | "pending"
  | "failure"
  | "inconclusive"
  | "stopped"
  | "corrected"
  | "verified"
  | "disputed";

/**
 * Handbook section 8: a bounded field trial is declared before its outcome is
 * known, then amended with observations. The prediction, the rival and the stop
 * rule are frozen at declaration; an observation is recorded later and never
 * required. "No response", "declined" and "not yet observed" stay distinct from
 * a paid outcome, and a model may summarize this record but cannot fill it.
 */
export function FieldTrialPanel({ onClose }: { onClose: () => void }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const [trials, setTrials] = useState<Trial[]>([]);
  const [runs, setRuns] = useState<RunOption[]>([]);
  const [patterns, setPatterns] = useState<
    Awaited<ReturnType<typeof api.listOutcomePatterns>>["items"]
  >([]);
  const [runId, setRunId] = useState("");
  const [basis, setBasis] = useState<Trial["basis"]>("operator_replay");
  const [owner, setOwner] = useState("");
  const [question, setQuestion] = useState("");
  const [eligible, setEligible] = useState("");
  const [excluded, setExcluded] = useState("");
  const [sampleRule, setSampleRule] = useState("Next consecutive eligible cases; keep every exclusion");
  const [prediction, setPrediction] = useState("");
  const [rival, setRival] = useState("");
  const [measures, setMeasures] = useState("");
  const [stopIf, setStopIf] = useState("");
  const [nextReview, setNextReview] = useState("");
  // Handbook 8: a live trial agrees its controls before it starts. `basis` above
  // already selects synthetic / replay / live.
  const [approver, setApprover] = useState("");
  const [stopper, setStopper] = useState("");
  const [period, setPeriod] = useState("");
  const [exceptionHandling, setExceptionHandling] = useState("");
  const [rollback, setRollback] = useState("");
  // M6.1: a live trial freezes what it compares before it starts.
  const [threshold, setThreshold] = useState("");
  const [baseline, setBaseline] = useState("");
  const [comparisonMethod, setComparisonMethod] = useState("");
  const [schedule, setSchedule] = useState("");
  const [dataCustodian, setDataCustodian] = useState("");
  const [shiftedBurden, setShiftedBurden] = useState("");
  const liveControlsMissing =
    basis === "live_trial" &&
    (
      [
        runId,
        nextReview,
        threshold,
        baseline,
        comparisonMethod,
        schedule,
        dataCustodian,
        shiftedBurden,
        approver,
        stopper,
        period,
        exceptionHandling,
        rollback,
      ] as string[]
    ).some((value) => !value.trim());
  const [observation, setObservation] = useState<Record<string, string>>({});
  // M6.2: a typed status, and an independent reviewer who can reproduce a figure.
  const [statuses, setStatuses] = useState<Record<string, TrialObservationStatus>>({});
  const [reviewers, setReviewers] = useState<Record<string, string>>({});
  // R2-2: a dated, reasoned correction to a preregistered field.
  const [amendField, setAmendField] = useState<Record<string, string>>({});
  const [amendValue, setAmendValue] = useState<Record<string, string>>({});
  const [amendReason, setAmendReason] = useState<Record<string, string>>({});
  const [amendBy, setAmendBy] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    if (!blueprintId) return;
    const [trialRows, runRows, patternRows] = await Promise.all([
      api.listTrials(blueprintId),
      api.listDecisionRuns(blueprintId),
      api.listOutcomePatterns(blueprintId),
    ]);
    setTrials(trialRows.items);
    setRuns(runRows.items);
    setPatterns(patternRows.items);
  };

  useEffect(() => {
    void refresh().catch((problem: unknown) =>
      setError(problem instanceof Error ? problem.message : "Could not load the trials."),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blueprintId]);

  const declare = async () => {
    if (!blueprintId) return;
    setBusy(true);
    setError(null);
    try {
      await api.createTrial(blueprintId, {
        decision_run_id: runId || null,
        basis,
        owner_role: owner.trim(),
        question: question.trim(),
        eligible: eligible.trim(),
        excluded: excluded.trim(),
        sample_rule: sampleRule.trim(),
        prediction: prediction.trim(),
        rival: rival.trim(),
        measures: measures
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
        stop_if: stopIf.trim(),
        next_review: nextReview.trim() || null,
        approver: approver.trim() || null,
        stopper: stopper.trim() || null,
        period: period.trim() || null,
        exception_handling: exceptionHandling.trim() || null,
        rollback: rollback.trim() || null,
        threshold: threshold.trim() || null,
        baseline: baseline.trim() || null,
        comparison_method: comparisonMethod.trim() || null,
        schedule: schedule.trim() || null,
        data_custodian: dataCustodian.trim() || null,
        shifted_burden: shiftedBurden.trim() || null,
      });
      setPrediction("");
      setRival("");
      setMeasures("");
      await refresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The trial was not declared.");
    } finally {
      setBusy(false);
    }
  };

  const review = async (trial: Trial, decision: "verified" | "disputed") => {
    const latest = trial.observations?.at(-1);
    const reviewer = (reviewers[trial.id] ?? "").trim();
    if (!latest) {
      setError("Record an observation before reviewing it.");
      return;
    }
    if (!reviewer) {
      setError("Name the independent reviewer.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.reviewTrialObservation(trial.id, latest.id, { reviewer, decision });
      await refresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The review was not recorded.");
    } finally {
      setBusy(false);
    }
  };

  const amendControl = async (trial: Trial) => {
    const field = amendField[trial.id] ?? AMENDABLE_FIELDS[0].field;
    const value = amendValue[trial.id] ?? "";
    const reason = amendReason[trial.id] ?? "";
    const problem = amendmentProblem({ field, value, reason, amendedBy: amendBy[trial.id] ?? "" });
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.amendTrial(trial.id, {
        field,
        value: value.trim(),
        reason: reason.trim(),
        amended_by: (amendBy[trial.id] ?? "").trim(),
      });
      setAmendValue((current) => ({ ...current, [trial.id]: "" }));
      setAmendReason((current) => ({ ...current, [trial.id]: "" }));
      await refresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The amendment was not recorded.");
    } finally {
      setBusy(false);
    }
  };

  const amend = async (trial: Trial, verdict: Trial["operator_verdict"]) => {
    setBusy(true);
    setError(null);
    try {
      const text = observation[trial.id] ?? "";
      await api.updateTrial(trial.id, {
        observed: text.trim() ? text.trim() : trial.observed,
        operator_verdict: verdict,
        status: statuses[trial.id] ?? undefined,
        recorded_by: trial.owner_role,
      });
      await refresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The trial was not amended.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Field trials" id="trial-panel">
      <header className="drawer__head">
        <h2>Field trials</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        <h3>Declare a bounded trial</h3>
        <p className="hint">
          Declare it before you look at the outcomes. The prediction and the rival are frozen here;
          an observation is recorded later.
        </p>
        <div className="two-up">
          <label className="mini-field" htmlFor="trial-run">
            <span>Frozen run</span>
            <select id="trial-run" value={runId} onChange={(event) => setRunId(event.target.value)}>
              <option value="">no frozen run</option>
              {runs.map((run) => (
                <option key={run.id} value={run.id}>
                  {run.id} · {run.metric} · {run.created_at.slice(0, 10)}
                </option>
              ))}
            </select>
          </label>
          <label className="mini-field" htmlFor="trial-basis">
            <span>Basis</span>
            <select
              id="trial-basis"
              value={basis}
              onChange={(event) => setBasis(event.target.value as Trial["basis"])}
            >
              <option value="synthetic_example">synthetic example</option>
              <option value="operator_replay">operator replay</option>
              <option value="live_trial">live trial</option>
            </select>
          </label>
        </div>
        <label className="mini-field" htmlFor="trial-owner">
          <span>Owner role (who can approve and stop it)</span>
          <input id="trial-owner" type="text" value={owner} onChange={(event) => setOwner(event.target.value)} />
        </label>
        <label className="mini-field" htmlFor="trial-question">
          <span>Question</span>
          <input id="trial-question" type="text" value={question} onChange={(event) => setQuestion(event.target.value)} />
        </label>
        <div className="two-up">
          <label className="mini-field" htmlFor="trial-eligible">
            <span>Eligible cohort</span>
            <input id="trial-eligible" type="text" value={eligible} onChange={(event) => setEligible(event.target.value)} />
          </label>
          <label className="mini-field" htmlFor="trial-excluded">
            <span>Excluded</span>
            <input id="trial-excluded" type="text" value={excluded} onChange={(event) => setExcluded(event.target.value)} />
          </label>
        </div>
        <label className="mini-field" htmlFor="trial-sample">
          <span>Sample rule</span>
          <input id="trial-sample" type="text" value={sampleRule} onChange={(event) => setSampleRule(event.target.value)} />
        </label>
        <label className="mini-field" htmlFor="trial-prediction">
          <span>Prediction (frozen now)</span>
          <textarea
            id="trial-prediction"
            rows={2}
            value={prediction}
            onChange={(event) => setPrediction(event.target.value)}
          />
        </label>
        <label className="mini-field" htmlFor="trial-rival">
          <span>Rival explanation</span>
          <textarea id="trial-rival" rows={2} value={rival} onChange={(event) => setRival(event.target.value)} />
        </label>
        <label className="mini-field" htmlFor="trial-measures">
          <span>Measures (one per line)</span>
          <textarea id="trial-measures" rows={3} value={measures} onChange={(event) => setMeasures(event.target.value)} />
        </label>
        <div className="two-up">
          <label className="mini-field" htmlFor="trial-stop">
            <span>Stop if</span>
            <input id="trial-stop" type="text" value={stopIf} onChange={(event) => setStopIf(event.target.value)} />
          </label>
          <label className="mini-field" htmlFor="trial-review">
            <span>Next review</span>
            <input id="trial-review" type="date" value={nextReview} onChange={(event) => setNextReview(event.target.value)} />
          </label>
        </div>
        <fieldset className="mini-field" id="trial-controls">
          <legend>Controls the operator agrees before a live trial</legend>
          <label htmlFor="trial-approver">
            <span>Who can approve it</span>
            <input id="trial-approver" type="text" value={approver} onChange={(event) => setApprover(event.target.value)} />
          </label>
          <label htmlFor="trial-stopper">
            <span>Who can stop it</span>
            <input id="trial-stopper" type="text" value={stopper} onChange={(event) => setStopper(event.target.value)} />
          </label>
          <label htmlFor="trial-period">
            <span>Period</span>
            <input id="trial-period" type="text" value={period} onChange={(event) => setPeriod(event.target.value)} />
          </label>
          <label htmlFor="trial-exception">
            <span>Exception handling</span>
            <input
              id="trial-exception"
              type="text"
              value={exceptionHandling}
              onChange={(event) => setExceptionHandling(event.target.value)}
            />
          </label>
          <label htmlFor="trial-rollback">
            <span>Rollback</span>
            <input id="trial-rollback" type="text" value={rollback} onChange={(event) => setRollback(event.target.value)} />
          </label>
          <label htmlFor="trial-threshold">
            <span>Threshold</span>
            <input id="trial-threshold" type="text" value={threshold} onChange={(event) => setThreshold(event.target.value)} />
          </label>
          <label htmlFor="trial-baseline">
            <span>Baseline</span>
            <input id="trial-baseline" type="text" value={baseline} onChange={(event) => setBaseline(event.target.value)} />
          </label>
          <label htmlFor="trial-method">
            <span>Comparison method</span>
            <input id="trial-method" type="text" value={comparisonMethod} onChange={(event) => setComparisonMethod(event.target.value)} />
          </label>
          <label htmlFor="trial-schedule">
            <span>Intended schedule</span>
            <input id="trial-schedule" type="text" value={schedule} onChange={(event) => setSchedule(event.target.value)} />
          </label>
          <label htmlFor="trial-custodian">
            <span>Data custodian</span>
            <input id="trial-custodian" type="text" value={dataCustodian} onChange={(event) => setDataCustodian(event.target.value)} />
          </label>
          <label htmlFor="trial-shifted">
            <span>How shifted burden is measured</span>
            <input id="trial-shifted" type="text" value={shiftedBurden} onChange={(event) => setShiftedBurden(event.target.value)} />
          </label>
        </fieldset>
        {liveControlsMissing && (
          <p className="banner" role="status" id="trial-controls-gap">
            A live trial must freeze the compared run (and its threshold, baseline and comparison
            method), the schedule, the data custodian, the review date, the shifted-burden
            measurement, and who can approve, stop, handle exceptions and roll back. A synthetic
            example or a replay may leave them open.
          </p>
        )}
        <button
          id="declare-trial"
          type="button"
          className="button"
          disabled={
            busy ||
            !owner.trim() ||
            !question.trim() ||
            !eligible.trim() ||
            !prediction.trim() ||
            !rival.trim() ||
            liveControlsMissing ||
            !measures.trim() ||
            !stopIf.trim()
          }
          onClick={() => void declare()}
        >
          Declare the trial
        </button>

        <h3>Declared trials</h3>
        <ul className="log-list" id="trial-list">
          {trials.map((trial) => (
            <li key={trial.id} data-trial={trial.id} data-verdict={trial.operator_verdict}>
              <div className="log__meta">
                <span>{trial.owner_role}</span>
                <span className="badge">{trial.operator_verdict}</span>
                <span className="small muted">{trial.basis}</span>
              </div>
              <p>{trial.question}</p>
              <p className="small muted">Eligible: {trial.eligible} · Excluded: {trial.excluded || "none"}</p>
              <p className="small">Prediction (frozen): {trial.prediction}</p>
              <p className="small muted">Rival: {trial.rival}</p>
              <p className="small muted">Measures: {trial.measures.join(", ")} · Stop if: {trial.stop_if}</p>
        <p className="small" id={`trial-controls-${trial.id}`}>
          {trial.controls_complete
            ? `Controls: approved by ${trial.approver}, stopped by ${trial.stopper}, ${trial.period}; rollback: ${trial.rollback}.` +
              (amendedAfterDataNote(trial) ? ` Amended after data: ${amendedAfterDataNote(trial)}` : "")
            : "Controls not agreed: a live trial needs an approver, a stopper, a period, exception handling, a rollback, the frozen run, threshold, baseline, comparison method, schedule, data custodian, review date and shifted-burden measurement."}
        </p>
        {trial.preregistered_on_unverified_run && (
          <p className="banner" role="status" id={`trial-unverified-run-${trial.id}`}>
            {preregisteredOnUnverified(trial.decision_run_status)}
          </p>
        )}
        {trial.preregistered && (
          <p className="small" id={`trial-prereg-${trial.id}`}>
            Preregistered: threshold {trial.threshold}; baseline {trial.baseline}; method{" "}
            {trial.comparison_method}; schedule {trial.schedule}; custodian{" "}
            {trial.data_custodian}; shifted burden {trial.shifted_burden}.
            {trial.amended_after_data && trial.amended_after_data.length > 0 && (
              <>
                {" "}
                <strong data-amended-after-data={trial.amended_after_data.join(",")}>
                  {amendedAfterDataNote(trial)}
                </strong>
              </>
            )}
          </p>
        )}
        {(trial.amendments?.length ?? 0) > 0 && (
          <div id={`trial-amendments-${trial.id}`} data-amended={(trial.amended_fields ?? []).join(",")}>
            <p className="small">
              Amended since it was declared: {amendedFieldLabels(trial).join(", ")}. The values above
              are the ones in force; the declared ones stay on the record.
            </p>
            <ul className="log-list">
              {trial.amendments?.map((amendment) => (
                <li key={amendment.id} className="small muted" data-amendment={amendment.id}>
                  {amendmentLine(amendment)}
                </li>
              ))}
            </ul>
          </div>
        )}
        <details id={`trial-amend-form-${trial.id}`}>
          <summary>Amend a preregistered field</summary>
          <p className="small muted">
            The declared value is kept; the correction is dated and needs a reason.
          </p>
          {amendmentWarning(trial, amendField[trial.id] ?? AMENDABLE_FIELDS[0].field) && (
            <p className="small" id={`trial-amend-warning-${trial.id}`} role="status">
              {amendmentWarning(trial, amendField[trial.id] ?? AMENDABLE_FIELDS[0].field)}
            </p>
          )}
          <label className="mini-field" htmlFor={`trial-amend-field-${trial.id}`}>
            <span>Field</span>
            <select
              id={`trial-amend-field-${trial.id}`}
              value={amendField[trial.id] ?? AMENDABLE_FIELDS[0].field}
              onChange={(event) =>
                setAmendField((current) => ({ ...current, [trial.id]: event.target.value }))
              }
            >
              {AMENDABLE_FIELDS.map((entry) => (
                <option key={entry.field} value={entry.field}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>
          <label className="mini-field" htmlFor={`trial-amend-value-${trial.id}`}>
            <span>New value</span>
            <input
              id={`trial-amend-value-${trial.id}`}
              type="text"
              value={amendValue[trial.id] ?? ""}
              onChange={(event) =>
                setAmendValue((current) => ({ ...current, [trial.id]: event.target.value }))
              }
            />
          </label>
          <label className="mini-field" htmlFor={`trial-amend-reason-${trial.id}`}>
            <span>Reason (required)</span>
            <input
              id={`trial-amend-reason-${trial.id}`}
              type="text"
              value={amendReason[trial.id] ?? ""}
              onChange={(event) =>
                setAmendReason((current) => ({ ...current, [trial.id]: event.target.value }))
              }
            />
          </label>
          <label className="mini-field" htmlFor={`trial-amend-by-${trial.id}`}>
            <span>Amended by (required)</span>
            <input
              id={`trial-amend-by-${trial.id}`}
              type="text"
              value={amendBy[trial.id] ?? ""}
              onChange={(event) =>
                setAmendBy((current) => ({ ...current, [trial.id]: event.target.value }))
              }
            />
          </label>
          <button
            id={`trial-amend-${trial.id}`}
            type="button"
            className="button button--quiet"
            disabled={
              busy ||
              amendmentProblem({
                field: amendField[trial.id] ?? AMENDABLE_FIELDS[0].field,
                value: amendValue[trial.id] ?? "",
                reason: amendReason[trial.id] ?? "",
                amendedBy: amendBy[trial.id] ?? "",
              }) !== null
            }
            onClick={() => void amendControl(trial)}
          >
            Record the amendment
          </button>
        </details>
              <p className="small" id={`trial-observed-${trial.id}`}>
                {observationHeading(trial)}: {trial.observed ?? "not yet observed"}
                {historicalOnly(trial) && (
                  <span className="badge" data-historical-report="true">
                    {" "}
                    {HISTORICAL_LABEL}
                  </span>
                )}
              </p>
              {/* Handbook section 8: predicted versus observed, and every dated
                  amendment kept, so a correction never erases what it replaced. */}
              <p className="small muted" id={`trial-compare-${trial.id}`}>
                Predicted: {trial.prediction} · {observationHeading(trial)}:{" "}
                {trial.observed ?? "not yet observed"} ·
                Verdict: {trial.operator_verdict}
              </p>
              {(trial.observations?.length ?? 0) > 0 && (
                <ul className="log-list" id={`trial-history-${trial.id}`}>
                  {trial.observations?.map((entry, index) => (
                    <li key={entry.id} className="small muted" data-observation={entry.id}>
                      {index + 1}. {entry.recorded_at.slice(0, 10)} · {entry.operator_verdict} ·{" "}
                      {entry.observed ?? "no text recorded"}
                      {isHistoricalEntry(entry) && (
                        <span className="badge" data-historical-report="true">
                          {" "}
                          {HISTORICAL_LABEL}
                        </span>
                      )}
                      {!isHistoricalEntry(entry) && entry.status && entry.status !== "pending" && (
                        <span className="badge" data-status={entry.status}>
                          {" "}
                          {entry.status}
                        </span>
                      )}
                      {(entry.measurements ?? []).length > 0 && (
                        <span>
                          {" "}
                          ·{" "}
                          {entry.measurements
                            ?.map(
                              (measure) =>
                                measure.name +
                                " " +
                                String(measure.value ?? "?") +
                                (measure.unit ? " " + measure.unit : "") +
                                (measure.denominator ? " of " + measure.denominator : ""),
                            )
                            .join("; ")}
                        </span>
                      )}
                      {(entry.provenance ?? []).length > 0 && (
                        <span>
                          {" "}
                          · source:{" "}
                          {entry.provenance
                            ?.map(
                              (item) =>
                                (item.title ?? item.label ?? item.source_id ?? "unrecorded") +
                                (item.stale ? " (stale)" : ""),
                            )
                            .join(", ")}
                        </span>
                      )}
                      {entry.reviewer && (
                        <span>
                          {" "}
                          · reviewed by {entry.reviewer}
                          {entry.reviewed_at ? " on " + entry.reviewed_at.slice(0, 10) : ""}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {trial.decision_run_id && (
                <p className="small muted" id={`trial-run-${trial.id}`}>
                  Frozen run: {trial.decision_run_id} · {runStatusLabel(trial.decision_run_status)}
                </p>
              )}
              <label className="mini-field" htmlFor={`trial-status-${trial.id}`}>
                <span>Observation status</span>
                <select
                  id={`trial-status-${trial.id}`}
                  value={statuses[trial.id] ?? "pending"}
                  onChange={(event) =>
                    setStatuses((current) => ({
                      ...current,
                      [trial.id]: event.target.value as TrialObservationStatus,
                    }))
                  }
                >
                  {(
                    ["pending", "failure", "inconclusive", "stopped", "corrected"] as const
                  ).map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
              </label>
              <textarea
                id={`trial-observation-${trial.id}`}
                rows={2}
                placeholder="Record what was observed, with its cohort and cutoff"
                value={observation[trial.id] ?? ""}
                onChange={(event) =>
                  setObservation((current) => ({ ...current, [trial.id]: event.target.value }))
                }
              />
              <div className="row">
                {(["retain", "revise", "retire"] as const).map((verdict) => (
                  <button
                    key={verdict}
                    id={`trial-${verdict}-${trial.id}`}
                    type="button"
                    className="button button--quiet"
                    disabled={busy}
                    onClick={() => void amend(trial, verdict)}
                  >
                    {verdict}
                  </button>
                ))}
              </div>
              <div className="row">
                <label className="mini-field" htmlFor={`trial-reviewer-${trial.id}`}>
                  <span>Independent reviewer</span>
                  <input
                    id={`trial-reviewer-${trial.id}`}
                    type="text"
                    value={reviewers[trial.id] ?? ""}
                    onChange={(event) =>
                      setReviewers((current) => ({ ...current, [trial.id]: event.target.value }))
                    }
                  />
                </label>
                <button
                  id={`trial-verify-${trial.id}`}
                  type="button"
                  className="button button--quiet"
                  disabled={
                    busy ||
                    (trial.observations?.length ?? 0) === 0 ||
                    isHistoricalEntry(trial.observations?.at(-1) ?? {})
                  }
                  title={
                    isHistoricalEntry(trial.observations?.at(-1) ?? {})
                      ? "A historical report has no typed measurement to verify."
                      : undefined
                  }
                  onClick={() => void review(trial, "verified")}
                >
                  Verify
                </button>
                <button
                  id={`trial-dispute-${trial.id}`}
                  type="button"
                  className="button button--quiet"
                  disabled={busy || (trial.observations?.length ?? 0) === 0}
                  onClick={() => void review(trial, "disputed")}
                >
                  Dispute
                </button>
              </div>
              <TrialMeasurementForm trialId={trial.id} />
            </li>
          ))}
          {trials.length === 0 && <li className="hint">No trial declared yet.</li>}
        </ul>
        {error && (
          <p id="trial-error" role="alert" className="error-text">
            {error}
          </p>
        )}
        {patterns.length > 0 && (
          <section id="outcome-patterns">
            <h3>Reviewed outcome patterns</h3>
            <p className="small muted">
              A different company sees the pattern and its local questions, never an amount, a name
              or a claim of achieved savings.
            </p>
            <ul className="log-list">
              {patterns.map((pattern) => (
                <li key={pattern.id} data-pattern={pattern.id}>
                  <span>{pattern.title}</span>{" "}
                  <span className="badge" data-outcome={pattern.outcome}>
                    {pattern.outcome}
                  </span>{" "}
                  <span className="small muted">
                    {pattern.mechanism} · {pattern.constraint} · {pattern.review_status}
                    {pattern.transferable ? " · transferable" : " · not transferable"}
                  </span>
                  {!pattern.transferable && (
                    <p className="small muted">Why not: {pattern.limitations}</p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        <p className="hint">
          An agreement, an invoice and actual cash are recorded elsewhere: a completed payment is a
          commercial outcome, not a practice credit.
        </p>
      </section>
    </div>
  );
}
