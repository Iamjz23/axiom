import { useState } from "react";
import type { ProtocolAssessment, Trial } from "../api/client";
import { rubricSummary, type RubricRecord } from "../domain/rubric";
import { elapsedMs, formatDuration, practiceOf, visibleAnswers } from "../domain/protocolPractice";
import { CONSENT_LABELS, ROLE_LABELS, VISIBILITY_LABELS } from "./ProtocolPracticeFields";

export type ProtocolStep = { id: string; title: string };

function stamp(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

/** One finalized assessment, read-only. Superseded ones are labelled as such. */
export function AssessmentFacts({
  assessment,
  steps,
}: {
  assessment: ProtocolAssessment;
  steps: ProtocolStep[];
}) {
  const answers = visibleAnswers(assessment.answers);
  const practice = practiceOf(assessment);
  const legacy = assessment.practice ? !assessment.practice.typed : true;
  const record = assessment.record as unknown as RubricRecord;
  const wall = elapsedMs(practice.startedAt, assessment.recorded_at);
  return (
    <div data-assessment-facts={assessment.id}>
      <p className="small" data-passed={String(record.passed)}>
        {rubricSummary(record)}
      </p>
      {legacy && (
        <p className="small muted" data-legacy-practice="true">
          Recorded before the practice context was typed: observer, assistance and evidence are
          read from the original record and were not validated against the notebook's sources.
        </p>
      )}
      <dl className="rows protocol-facts">
        <div className="row">
          <dt>Reviewer role</dt>
          <dd>{ROLE_LABELS[assessment.reviewer_role]}</dd>
        </div>
        <div className="row">
          <dt>Observer</dt>
          <dd>{practice.observer || "not recorded"}</dd>
        </div>
        <div className="row">
          <dt>Observed at</dt>
          <dd>{stamp(assessment.observed_at)}</dd>
        </div>
        <div className="row">
          <dt>Started</dt>
          <dd>{practice.startedAt ? stamp(practice.startedAt) : "not recorded"}</dd>
        </div>
        <div className="row">
          <dt>Elapsed wall time</dt>
          <dd data-testid="finalized-wall">{formatDuration(wall)}</dd>
        </div>
        <div className="row">
          <dt>Active study time</dt>
          <dd data-testid="finalized-active">
            {practice.startedAt ? formatDuration(practice.activeMs) : "not recorded"}
          </dd>
        </div>
        <div className="row">
          <dt>Consent</dt>
          <dd>{CONSENT_LABELS[assessment.consent]}</dd>
        </div>
        <div className="row">
          <dt>Evidence visibility</dt>
          <dd>{VISIBILITY_LABELS[assessment.evidence_visibility]}</dd>
        </div>
        <div className="row">
          <dt>Rubric</dt>
          <dd>{assessment.rubric_version}</dd>
        </div>
        <div className="row">
          <dt>Frozen run</dt>
          <dd>{assessment.decision_run_id ?? "none"}</dd>
        </div>
        <div className="row">
          <dt>Branch revision</dt>
          <dd>{assessment.branch_revision ?? "not recorded"}</dd>
        </div>
      </dl>

      <h4>Assistance received</h4>
      {assessment.prompts.length === 0 ? (
        <p className="small" data-assistance="0">
          None recorded.
        </p>
      ) : (
        <ul className="log-list" data-assistance={assessment.prompts.length}>
          {assessment.prompts.map((entry, index) => (
            <li key={`${index}-${entry}`}>{entry}</li>
          ))}
        </ul>
      )}

      <h4>Evidence links</h4>
      {practice.evidence.length === 0 ? (
        <p className="small">None linked.</p>
      ) : (
        <ul className="log-list">
          {practice.evidence.map((link) => (
            <li key={link.id} data-evidence-id={link.id}>
              {link.title}
              {link.version ? ` (version ${link.version})` : ""}
            </li>
          ))}
        </ul>
      )}

      <h4>Answers</h4>
      <ul className="log-list">
        {steps.map((step) => (
          <li key={step.id}>
            <strong>{step.title}</strong>: {answers[step.id] || "not recorded"}
          </li>
        ))}
      </ul>
      <ul className="log-list">
        {record.marks.map((mark) => (
          <li key={mark.element} data-unaided={String(mark.unaided)}>
            {mark.element}: {mark.unaided ? "unaided" : "not unaided"}
            {mark.note ? ` — ${mark.note}` : ""}
          </li>
        ))}
      </ul>
      <p className="small">Could not answer: {assessment.unanswered || "nothing recorded"}</p>
      <p className="small">Next evidence: {assessment.next_evidence || "nothing recorded"}</p>
      <p className="small">
        Commercial outcome (self-reported, not practice credit): {assessment.outcome}
      </p>
    </div>
  );
}

type Props = {
  current: ProtocolAssessment;
  superseded: ProtocolAssessment[];
  steps: ProtocolStep[];
  trials: Trial[];
  onAmend: () => void;
  onJoin: (trialId: string) => Promise<void>;
  joinError: string | null;
};

/**
 * The read-only face of a finalized assessment (UX-09): the dated record, the
 * assessments it replaced, and the join to a trial. Nothing here edits it.
 */
export function ProtocolAssessmentView({
  current,
  superseded,
  steps,
  trials,
  onAmend,
  onJoin,
  joinError,
}: Props) {
  const [trialId, setTrialId] = useState("");
  const [joining, setJoining] = useState(false);
  const unjoined = trials.filter((trial) => !current.trial_ids.includes(trial.id));
  const joined = trials.filter((trial) => current.trial_ids.includes(trial.id));

  return (
    <section
      id="protocol-finalized"
      aria-label="Finalized assessment"
      data-assessment-id={current.id}
      data-current="true"
    >
      <h3>Finalized assessment</h3>
      <p className="small" id="protocol-finalized-stamp">
        Recorded {stamp(current.recorded_at)}
        {current.supersedes_id ? ` · amends ${current.supersedes_id}` : ""} · read-only. A
        correction is a new assessment that names this one.
      </p>
      <AssessmentFacts assessment={current} steps={steps} />

      <div className="row">
        <button id="protocol-amend" type="button" className="button button--quiet" onClick={onAmend}>
          Amend this assessment
        </button>
      </div>

      <h4>Trial</h4>
      {joined.length > 0 && (
        <ul className="log-list" id="protocol-joined-trials">
          {joined.map((trial) => (
            <li key={trial.id} data-trial-id={trial.id}>
              Joined to trial: {trial.question}
            </li>
          ))}
        </ul>
      )}
      {unjoined.length > 0 ? (
        <div className="row">
          <label htmlFor="protocol-trial-select" className="visually-hidden">
            Trial to join this assessment to
          </label>
          <select
            id="protocol-trial-select"
            value={trialId}
            onChange={(event) => setTrialId(event.target.value)}
          >
            <option value="">Choose a trial…</option>
            {unjoined.map((trial) => (
              <option key={trial.id} value={trial.id}>
                {trial.question}
              </option>
            ))}
          </select>
          <button
            id="protocol-join-trial"
            type="button"
            className="button button--quiet"
            disabled={!trialId || joining}
            onClick={() => {
              setJoining(true);
              void onJoin(trialId).finally(() => {
                setJoining(false);
                setTrialId("");
              });
            }}
          >
            Join to trial
          </button>
        </div>
      ) : (
        joined.length === 0 && (
          <p className="small muted">This project has no trial to join. Open Trials to draft one.</p>
        )
      )}
      {joinError && (
        <p className="error-text" role="alert" id="protocol-join-error">
          {joinError}
        </p>
      )}

      {superseded.length > 0 && (
        <div id="protocol-superseded">
          <h4>Earlier assessments of this case (superseded)</h4>
          <ul className="log-list">
            {superseded.map((item) => {
              const record = item.record as unknown as RubricRecord;
              return (
                <li
                  key={item.id}
                  data-assessment-id={item.id}
                  data-current="false"
                  data-superseded-by={item.superseded_by ?? ""}
                >
                  <details>
                    <summary>
                      Superseded · {stamp(item.recorded_at)} · {record.unaidedCount}/5 unaided ·
                      replaced by {item.superseded_by}
                    </summary>
                    <AssessmentFacts assessment={item} steps={steps} />
                  </details>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
