import { useEffect, useState } from "react";
import { api } from "../api/client";
import { sessionId } from "../domain/session";
import { useBlueprint } from "../state/blueprint";
import {
  RUBRIC_ELEMENTS,
  rubricSummary,
  scoreRubric,
  type RubricMark,
  type RubricRecord,
} from "../domain/rubric";

/**
 * Handbook section 8, "Field experience protocol". Steps 1-7 are a sequence a
 * person runs with an operator: pick a real decision, ask for one ordinary case
 * and one hold, define the cohort before looking at outcomes, freeze the
 * baseline, agree the controls, score the three-minute explanation, and record
 * the commercial outcomes separately.
 *
 * The records themselves are human: no code can observe an operator's answer or
 * decide whether an explanation deserved four marks. What this panel does is
 * make the protocol runnable and keep the record in one shape, so a session is
 * not reconstructed from memory afterwards.
 */

type Step = {
  id: string;
  title: string;
  asks: string;
  /** The protocol step a record must not silently skip. */
  required: boolean;
};

const STEPS: Step[] = [
  {
    id: "decision",
    title: "1 · One real decision",
    asks: "Which posting or operator decision is this about, and what did you save?",
    required: true,
  },
  {
    id: "cases",
    title: "2 · An ordinary case and a hold",
    asks: "What happened in each, and what information was available when the decision was made?",
    required: true,
  },
  {
    id: "cohort",
    title: "3 · The next eligible cohort",
    asks: "Define the eligible cases before inspecting any outcome, and how cases were missed.",
    required: true,
  },
  {
    id: "freeze",
    title: "4 · Freeze the baseline and the stop rule",
    asks: "Which frozen run carries the prediction, and what stops the test?",
    required: true,
  },
  {
    id: "live",
    title: "5 · The live-trial decision",
    asks: "If this goes live: who approves it, who can stop it, for how long, and how do exceptions and rollback work?",
    required: false,
  },
];

const COMMERCIAL = [
  "interview invitation",
  "paid pilot proposed",
  "agreement",
  "fee invoiced",
  "cash received",
] as const;

export function FieldProtocolPanel({ onClose }: { onClose: () => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [marks, setMarks] = useState<Record<string, boolean>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [unanswered, setUnanswered] = useState("");
  const [nextEvidence, setNextEvidence] = useState("");
  const [outcome, setOutcome] = useState<string>("not yet observed");
  const [record, setRecord] = useState<RubricRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  // F09: the session is a notebook record, not panel state.
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const branchId = useBlueprint((state) => state.branchId);
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saved" | "error">("idle");

  useEffect(() => {
    if (!blueprintId) return;
    let cancelled = false;
    api
      .getProtocolSession(blueprintId, sessionId())
      .then((response) => {
        if (cancelled || !response.session) return;
        setAnswers(response.session.answers ?? {});
        setMarks(response.session.marks ?? {});
        setNotes(response.session.notes ?? {});
        setUnanswered(response.session.unanswered ?? "");
        setNextEvidence(response.session.next_evidence ?? "");
        setOutcome(response.session.outcome ?? "not yet observed");
        setRecord((response.session.record as RubricRecord | null) ?? null);
      })
      .catch((problem: unknown) =>
        setError(problem instanceof Error ? problem.message : "Could not load the session."),
      );
    return () => {
      cancelled = true;
    };
  }, [blueprintId]);

  const save = async () => {
    if (!blueprintId) return;
    setSaving(true);
    setSaveState("idle");
    try {
      await api.saveProtocolSession(blueprintId, {
        session_id: sessionId(),
        branch_id: branchId,
        answers,
        marks,
        notes,
        unanswered,
        next_evidence: nextEvidence,
        outcome,
        record: (record as unknown as Record<string, unknown> | null) ?? null,
      });
      setSaveState("saved");
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not save the session.");
      setSaveState("error");
    } finally {
      setSaving(false);
    }
  };

  const missing = STEPS.filter((step) => step.required && !(answers[step.id] ?? "").trim());

  const score = () => {
    setError(null);
    if (missing.length > 0) {
      setError(`The protocol is not finished: ${missing.map((step) => step.title).join(", ")}.`);
      return;
    }
    const rubricMarks: RubricMark[] = RUBRIC_ELEMENTS.map((element) => ({
      element: element.id,
      unaided: Boolean(marks[element.id]),
      note: (notes[element.id] ?? "").trim(),
    }));
    setRecord(
      scoreRubric({
        marks: rubricMarks,
        unanswered,
        nextEvidence,
      }),
    );
  };

  return (
    <div
      className="drawer"
      role="dialog"
      aria-modal="true"
      aria-label="Field protocol"
      id="field-protocol"
      style={{ overflowY: "auto", maxHeight: "100vh" }}
    >
      <header className="drawer__head">
        <h2>Field experience protocol</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <p className="small muted">
        This is the operator's session record. AXIOM does not score the interview; it keeps the
        steps in order and the marks in one shape, so the record is not reconstructed from memory.
      </p>

      {STEPS.map((step) => (
        <label className="mini-field" key={step.id} htmlFor={`protocol-${step.id}`}>
          <span>
            {step.title}
            {step.required ? "" : " (only if a live trial is proposed)"}
          </span>
          <textarea
            id={`protocol-${step.id}`}
            rows={2}
            value={answers[step.id] ?? ""}
            onChange={(event) => setAnswers({ ...answers, [step.id]: event.target.value })}
          />
          <span className="small muted">{step.asks}</span>
        </label>
      ))}

      <fieldset className="mini-field">
        <legend>6 · The three-minute explanation (at least 4/5 unaided, constraint correct)</legend>
        {RUBRIC_ELEMENTS.map((element) => (
          <div key={element.id} className="row">
            <label htmlFor={`rubric-${element.id}`}>
              <input
                id={`rubric-${element.id}`}
                type="checkbox"
                checked={Boolean(marks[element.id])}
                onChange={(event) => setMarks({ ...marks, [element.id]: event.target.checked })}
              />{" "}
              {element.label}
            </label>
            <input
              id={`rubric-note-${element.id}`}
              type="text"
              placeholder={element.asks}
              value={notes[element.id] ?? ""}
              onChange={(event) => setNotes({ ...notes, [element.id]: event.target.value })}
            />
          </div>
        ))}
      </fieldset>

      <label className="mini-field" htmlFor="protocol-unanswered">
        <span>Something the learner could not answer</span>
        <input
          id="protocol-unanswered"
          type="text"
          value={unanswered}
          onChange={(event) => setUnanswered(event.target.value)}
        />
      </label>
      <label className="mini-field" htmlFor="protocol-next-evidence">
        <span>The artifact or person that would settle it</span>
        <input
          id="protocol-next-evidence"
          type="text"
          value={nextEvidence}
          onChange={(event) => setNextEvidence(event.target.value)}
        />
      </label>
      <label className="mini-field" htmlFor="protocol-outcome">
        <span>7 · Commercial outcome (kept separate from practice credit)</span>
        <select id="protocol-outcome" value={outcome} onChange={(event) => setOutcome(event.target.value)}>
          {COMMERCIAL.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
          <option value="no response">no response</option>
          <option value="declined">declined</option>
          <option value="unknown">unknown</option>
          <option value="not yet observed">not yet observed</option>
        </select>
      </label>

      {error && (
        <p className="error-text" role="alert" id="protocol-error">
          {error}
        </p>
      )}
      <div className="row">
        <button id="protocol-score" type="button" className="button" onClick={score}>
          Score the session
        </button>
        <button
          id="save-protocol"
          type="button"
          className="button button--quiet"
          disabled={saving}
          onClick={() => void save()}
        >
          Save session
        </button>
        {saveState !== "idle" && (
          <span id="protocol-save-state" role="status" className="small muted">
            {saveState}
          </span>
        )}
      </div>

      {record && (
        <section id="protocol-record" aria-label="Session record">
          <h3>Session record</h3>
          <p id="protocol-verdict" data-passed={String(record.passed)}>
            {rubricSummary(record)}
          </p>
          <ul className="log-list">
            {record.marks.map((mark) => (
              <li key={mark.element} data-unaided={String(mark.unaided)}>
                {mark.element}: {mark.unaided ? "unaided" : "not unaided"}
                {mark.note ? ` — ${mark.note}` : ""}
              </li>
            ))}
          </ul>
          <p className="small">Could not answer: {record.unanswered || "nothing recorded"}</p>
          <p className="small">Next evidence: {record.nextEvidence || "nothing recorded"}</p>
          <p className="small" id="protocol-commercial">
            Commercial outcome (not practice credit): {outcome}
          </p>
        </section>
      )}
    </div>
  );
}
