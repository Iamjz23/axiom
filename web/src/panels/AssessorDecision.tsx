import { useState } from "react";
import { api, type Assessment } from "../api/client";

export const DECISION_LABELS = {
  accepted: "Accepted: the learner's score stands",
  revised: "Revised: the score or answer needs changing",
  rejected: "Rejected: the answer or score is not supported",
  inconclusive: "Inconclusive: the evidence does not settle it",
} as const;

type Decision = keyof typeof DECISION_LABELS;

function stamp(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

/**
 * M7.1 / D-46: an independent reviewer's decision on someone else's assessment.
 * It is appended, never merged into the learner's record, and the server refuses
 * an assessor who is the learner. This block is deliberately a separate, labelled
 * box: the line above it is the operator's self-report, this is the review.
 */
export function AssessorDecision({
  assessment,
  onRecorded,
}: {
  assessment: Assessment;
  onRecorded: () => void;
}) {
  const [assessor, setAssessor] = useState("");
  const [decision, setDecision] = useState<Decision>("accepted");
  const [rationale, setRationale] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "recorded">("idle");
  const [error, setError] = useState<string | null>(null);

  const standing = assessment.decisions?.length
    ? assessment.decisions[assessment.decisions.length - 1]
    : null;
  const earlier = (assessment.decisions ?? []).slice(0, -1);
  const id = assessment.id;

  const record = async () => {
    setError(null);
    if (!assessor.trim()) {
      setError("Name the independent assessor.");
      return;
    }
    if (!rationale.trim()) {
      setError("Give the rationale for the decision.");
      return;
    }
    setStatus("saving");
    try {
      await api.assessAssessment(id, {
        assessor: assessor.trim(),
        decision,
        note: rationale.trim(),
      });
      setStatus("recorded");
      setRationale("");
      onRecorded();
    } catch (problem) {
      setStatus("idle");
      setError(problem instanceof Error ? problem.message : "Could not record the decision.");
    }
  };

  return (
    <div
      className="independent-review"
      data-independent-review={id}
      data-decision={standing?.decision ?? "none"}
      role="group"
      aria-label="Independent assessor decision"
    >
      <p className="independent-review__label small">Independent review (not the learner's own record)</p>
      {standing ? (
        <p className="small" id={"assessor-standing-" + id}>
          {standing.decision} by {standing.assessor}
          {standing.recorded_at ? ` · ${stamp(standing.recorded_at)}` : ""}
          {standing.note ? ` — ${standing.note}` : ""}
          {standing.independence === "learner_unrecorded"
            ? " · independence not checked: the learner was not named"
            : ""}
        </p>
      ) : (
        <p className="small muted">No independent decision yet.</p>
      )}
      {earlier.length > 0 && (
        <ul className="log-list small" aria-label="Earlier decisions, superseded">
          {earlier.map((item) => (
            <li key={item.id}>
              Superseded: {item.decision} by {item.assessor} · {stamp(item.recorded_at)}
              {item.note ? ` — ${item.note}` : ""}
            </li>
          ))}
        </ul>
      )}
      <label className="mini-field" htmlFor={"assessor-name-" + id}>
        <span>Assessor (must not be the learner)</span>
        <input
          id={"assessor-name-" + id}
          type="text"
          maxLength={120}
          value={assessor}
          onChange={(event) => setAssessor(event.target.value)}
        />
      </label>
      <label className="mini-field" htmlFor={"assessor-decision-" + id}>
        <span>Decision</span>
        <select
          id={"assessor-decision-" + id}
          value={decision}
          onChange={(event) => setDecision(event.target.value as Decision)}
        >
          {(Object.keys(DECISION_LABELS) as Decision[]).map((value) => (
            <option key={value} value={value}>
              {DECISION_LABELS[value]}
            </option>
          ))}
        </select>
      </label>
      <label className="mini-field" htmlFor={"assessor-rationale-" + id}>
        <span>Rationale</span>
        <textarea
          id={"assessor-rationale-" + id}
          rows={2}
          maxLength={1000}
          value={rationale}
          onChange={(event) => setRationale(event.target.value)}
        />
      </label>
      <button
        id={"record-assessor-" + id}
        type="button"
        className="button button--quiet"
        disabled={status === "saving"}
        onClick={() => void record()}
      >
        {standing ? "Record a superseding decision" : "Record assessor decision"}
      </button>
      {status === "recorded" && (
        <span role="status" className="small muted" id={"assessor-status-" + id}>
          {" "}
          Decision recorded.
        </span>
      )}
      {error && (
        <p className="error-text" role="alert" id={"assessor-error-" + id}>
          {error}
        </p>
      )}
    </div>
  );
}
