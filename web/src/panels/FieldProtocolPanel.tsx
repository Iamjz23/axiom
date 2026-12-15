import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  api,
  type DecisionRun,
  type ProtocolAssessment,
  type ProtocolSession,
  type Trial,
} from "../api/client";
import { sessionId } from "../domain/session";
import { useBlueprint } from "../state/blueprint";
import {
  RUBRIC_ELEMENTS,
  rubricSummary,
  scoreRubric,
  type RubricMark,
  type RubricRecord,
} from "../domain/rubric";
import {
  assessmentContent,
  currentAssessment,
  draftMatchesAssessment,
  elapsedMs,
  emptyPractice,
  finalizeProblem,
  formatDuration,
  isBlankDraft,
  practiceOf,
  protocolCaseKey,
  recordActivity,
  saveStatusLabel,
  sameDraftContent,
  supersededAssessments,
  visibleAnswers,
  type PracticeMeta,
  type SaveStatus,
} from "../domain/protocolPractice";
import { ProtocolAssessmentView } from "./ProtocolAssessmentView";
import { ProtocolPracticeFields, type ProtocolFormContext } from "./ProtocolPracticeFields";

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
 *
 * UX-09: the session is a private, cancellable DRAFT that autosaves and shows its
 * state. Finalizing appends a dated assessment, which is read-only; a correction
 * is a new assessment that names the one it supersedes.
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

/** How long after the last edit the draft is saved on its own. */
const AUTOSAVE_MS = 700;

type Form = {
  answers: Record<string, string>;
  marks: Record<string, boolean>;
  notes: Record<string, string>;
  unanswered: string;
  nextEvidence: string;
  outcome: string;
  practice: PracticeMeta;
  context: ProtocolFormContext;
};

function blankForm(): Form {
  return {
    answers: {},
    marks: {},
    notes: {},
    unanswered: "",
    nextEvidence: "",
    outcome: "not yet observed",
    practice: emptyPractice(),
    context: {
      reviewer_role: "operator",
      observed_at: new Date().toISOString(),
      consent: "not_recorded",
      evidence_visibility: "private",
      decision_run_id: null,
    },
  };
}

function formFromSession(session: ProtocolSession): Form {
  const base = blankForm();
  const context = session.context ?? {};
  return {
    answers: visibleAnswers(session.answers),
    marks: session.marks ?? {},
    notes: session.notes ?? {},
    unanswered: session.unanswered ?? "",
    nextEvidence: session.next_evidence ?? "",
    outcome: session.outcome ?? "not yet observed",
    practice: practiceOf(session),
    context: {
      reviewer_role: context.reviewer_role ?? base.context.reviewer_role,
      observed_at: context.observed_at ?? base.context.observed_at,
      consent: context.consent ?? base.context.consent,
      evidence_visibility: context.evidence_visibility ?? base.context.evidence_visibility,
      decision_run_id: context.decision_run_id ?? session.decision_run_id ?? null,
    },
  };
}

function formFromAssessment(assessment: ProtocolAssessment): Form {
  const content = assessmentContent(assessment);
  return {
    answers: visibleAnswers(content.answers),
    marks: content.marks,
    notes: content.notes,
    unanswered: content.unanswered,
    nextEvidence: content.nextEvidence,
    outcome: content.outcome,
    practice: content.practice,
    context: {
      reviewer_role: assessment.reviewer_role,
      observed_at: assessment.observed_at,
      consent: assessment.consent,
      evidence_visibility: assessment.evidence_visibility,
      decision_run_id: assessment.decision_run_id,
    },
  };
}

/** One notebook's draft: its version and whether unsaved edits remain. */
type Scope = {
  bp: string;
  sessionId: string;
  /** The case this draft belongs to, fixed when the scope was made. */
  caseKey: string;
  branchId: string | null;
  version: number | null;
  loaded: boolean;
  dirty: boolean;
  /** Bumped on every edit, so a save in flight cannot clear a newer edit's flag. */
  editSeq: number;
};

type Snapshot = {
  editSeq: number;
  payload: Parameters<typeof api.saveProtocolSession>[1];
};

function problemText(problem: unknown, fallback: string): string {
  return problem instanceof Error ? problem.message : fallback;
}

export function FieldProtocolPanel({ onClose }: { onClose: () => void }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const branchId = useBlueprint((state) => state.branchId);
  const sources = useBlueprint((state) => state.sources);

  const [form, setForm] = useState<Form>(blankForm);
  const [record, setRecord] = useState<RubricRecord | null>(null);
  const [recordStale, setRecordStale] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ kind: "idle" });
  const [assessments, setAssessments] = useState<ProtocolAssessment[]>([]);
  const [runs, setRuns] = useState<DecisionRun[]>([]);
  /** An amendment in progress: the form is open although the case is finalized. */
  const [amending, setAmending] = useState(false);
  const [trials, setTrials] = useState<Trial[]>([]);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  const [recorderCode, setRecorderCode] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [closeArmed, setCloseArmed] = useState(false);
  /** Edits not yet saved: the state label alone cannot say a newer edit is pending. */
  const [unsaved, setUnsaved] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // The live copies the debounced and serialized saves read.
  const formRef = useRef(form);
  const recordRef = useRef<RubricRecord | null>(record);
  const scopeRef = useRef<Scope>({
    bp: "",
    caseKey: "",
    branchId: null,
    sessionId: "",
    version: null,
    loaded: false,
    dirty: false,
    editSeq: 0,
  });
  const chainRef = useRef<Promise<unknown>>(Promise.resolve());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastActivityRef = useRef<number | null>(null);
  const finalizeKeyRef = useRef<string | null>(null);
  const caseKey = protocolCaseKey(blueprintId, branchId);
  // The latest case, read by load() (a button handler can outlive a render).
  const caseRef = useRef({ caseKey, branchId });
  caseRef.current = { caseKey, branchId };

  const commitForm = (next: Form) => {
    formRef.current = next;
    setForm(next);
  };
  const commitRecord = (next: RubricRecord | null) => {
    recordRef.current = next;
    setRecord(next);
  };

  const snapshotNow = (): Snapshot => {
    const scope = scopeRef.current;
    const current = formRef.current;
    return {
      editSeq: scope.editSeq,
      payload: {
        session_id: scope.sessionId,
        case_key: scope.caseKey,
        branch_id: scope.branchId,
        answers: current.answers,
        marks: current.marks,
        notes: current.notes,
        unanswered: current.unanswered,
        next_evidence: current.nextEvidence,
        outcome: current.outcome,
        record: (recordRef.current as unknown as Record<string, unknown> | null) ?? null,
        observer: current.practice.observer,
        started_at: current.practice.startedAt,
        active_ms: Math.round(current.practice.activeMs),
        assistance: current.practice.assistance,
        evidence_source_ids: current.practice.evidence.map((link) => link.id),
        context: {
          reviewer_role: current.context.reviewer_role,
          observed_at: current.context.observed_at,
          consent: current.context.consent,
          evidence_visibility: current.context.evidence_visibility,
          decision_run_id: current.context.decision_run_id,
          case_key: scope.caseKey,
        },
        autosave: true,
      },
    };
  };

  /** Save in order. Each run reads the scope's latest version when it starts. */
  const enqueueSave = (scope: Scope, snapshot: Snapshot): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      if (!scope.loaded) return false;
      const live = () => scopeRef.current === scope;
      if (live()) setSaveStatus({ kind: "saving" });
      try {
        const saved = await api.saveProtocolSession(scope.bp, {
          ...snapshot.payload,
          expected_version: scope.version ?? undefined,
        });
        scope.version = saved.version;
        if (scope.editSeq === snapshot.editSeq) scope.dirty = false;
        if (live()) {
          setSaveStatus({ kind: "saved", at: saved.autosaved_at ?? saved.updated_at });
          setError(null);
          if (!scope.dirty) setUnsaved(false);
        }
        return true;
      } catch (problem) {
        if (
          problem instanceof ApiError &&
          problem.code === "invalid_version" &&
          scope.version === null
        ) {
          // A first save whose response was lost: the row exists. If it holds what
          // this save carried, adopt its version; otherwise another tab wrote it.
          try {
            const existing = (await api.getProtocolSession(scope.bp, scope.sessionId)).session;
            if (existing && sameDraftContent(existing, snapshot.payload)) {
              scope.version = existing.version;
              if (scope.editSeq === snapshot.editSeq) scope.dirty = false;
              if (live()) {
                setSaveStatus({ kind: "saved", at: existing.autosaved_at ?? existing.updated_at });
                if (!scope.dirty) setUnsaved(false);
              }
              return true;
            }
          } catch {
            // fall through to the conflict below
          }
          if (live()) {
            setSaveStatus({
              kind: "conflict",
              message: "This session changed elsewhere; reload it before saving again.",
            });
          }
          return false;
        }
        if (problem instanceof ApiError && problem.code === "conflict") {
          if (live()) setSaveStatus({ kind: "conflict", message: problem.message });
          return false;
        }
        if (live()) {
          setSaveStatus({
            kind: "failed",
            message: problemText(problem, "Could not save the draft."),
          });
        }
        return false;
      }
    };
    const result = chainRef.current.then(run, run);
    chainRef.current = result.catch(() => undefined);
    return result;
  };

  const scheduleAutosave = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const scope = scopeRef.current;
      if (scope.loaded && scope.dirty) void enqueueSave(scope, snapshotNow());
    }, AUTOSAVE_MS);
  };

  /** Save anything unsaved and wait; true when nothing unsaved remains. */
  const flush = async (): Promise<boolean> => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const scope = scopeRef.current;
    if (!scope.loaded) return false;
    if (scope.dirty) return enqueueSave(scope, snapshotNow());
    await chainRef.current;
    return !scope.dirty;
  };

  /** An edit: credit the activity, drop a stale score if the inputs changed, autosave. */
  const edit = (mutate: (current: Form) => Form, options: { invalidate?: boolean } = {}) => {
    const scope = scopeRef.current;
    if (!scope.loaded) return;
    const at = Date.now();
    const next = mutate(formRef.current);
    commitForm({ ...next, practice: recordActivity(next.practice, lastActivityRef.current, at) });
    lastActivityRef.current = at;
    if (options.invalidate !== false) {
      commitRecord(null);
      setRecordStale(false);
    }
    finalizeKeyRef.current = null;
    setNotice(null);
    setCloseArmed(false);
    scope.dirty = true;
    scope.editSeq += 1;
    setUnsaved(true);
    scheduleAutosave();
  };

  const load = async () => {
    const scope: Scope = {
      bp: blueprintId ?? "",
      caseKey: caseRef.current.caseKey,
      branchId: caseRef.current.branchId,
      sessionId: sessionId(),
      version: null,
      loaded: false,
      dirty: false,
      editSeq: 0,
    };
    scopeRef.current = scope;
    // A different notebook shares nothing with the last one: clear before reading.
    commitForm(blankForm());
    commitRecord(null);
    setRecordStale(false);
    setAssessments([]);
    setRuns([]);
    setAmending(false);
    setTrials([]);
    setError(null);
    setNotice(null);
    setJoinError(null);
    setConfirmDiscard(false);
    setSaveStatus({ kind: "idle" });
    setUnsaved(false);
    setLoaded(false);
    lastActivityRef.current = null;
    finalizeKeyRef.current = null;
    setRecorderCode("");
    if (!blueprintId) return;
    try {
      const [stored, finalized] = await Promise.all([
        api.getProtocolSession(blueprintId, scope.sessionId, scope.caseKey),
        api.listProtocolAssessments(blueprintId, { session_id: scope.sessionId }),
      ]);
      if (scopeRef.current !== scope) return;
      const session = stored.session;
      if (session) {
        scope.version = session.version;
        if (session.draft_state !== "cancelled") {
          commitForm(formFromSession(session));
          commitRecord((session.record as RubricRecord | null) ?? null);
          setRecordStale(session.record_stale);
          if (session.autosaved_at) {
            setSaveStatus({ kind: "saved", at: session.autosaved_at });
          }
        }
      }
      setAssessments(finalized.items);
      // A draft that differs from the finalized case, and is not empty, is an
      // amendment that was in progress when the panel closed.
      const finalizedNow = currentAssessment(finalized.items, scope.caseKey);
      const draftContent = formRef.current;
      setAmending(
        finalizedNow !== null &&
          !isBlankDraft(draftContent) &&
          !draftMatchesAssessment(draftContent, finalizedNow),
      );
      scope.loaded = true;
      setLoaded(true);
      void api
        .listDecisionRuns(blueprintId)
        .then((response) => {
          if (scopeRef.current === scope) setRuns(response.items);
        })
        .catch(() => undefined);
      void api
        .listTrials(blueprintId)
        .then((response) => {
          if (scopeRef.current === scope) setTrials(response.items);
        })
        .catch(() => undefined);
      void useBlueprint
        .getState()
        .refreshSources()
        .catch(() => undefined);
    } catch (problem) {
      if (scopeRef.current !== scope) return;
      setError(problemText(problem, "Could not load the session."));
    }
  };

  useEffect(() => {
    void load();
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      // Closing the panel, or opening another notebook, must not lose an edit.
      const scope = scopeRef.current;
      if (scope.loaded && scope.dirty) void enqueueSave(scope, snapshotNow());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blueprintId, caseKey]);

  useEffect(() => {
    const handle = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(handle);
  }, []);

  const current = currentAssessment(assessments, caseKey);
  const earlier = supersededAssessments(assessments, caseKey);
  const amendingOf = current && amending ? current : null;
  const readOnly = current !== null && !amending;

  const missing = STEPS.filter((step) => step.required && !(form.answers[step.id] ?? "").trim());

  const score = () => {
    setError(null);
    if (missing.length > 0) {
      setError(`The protocol is not finished: ${missing.map((step) => step.title).join(", ")}.`);
      return;
    }
    const latest = formRef.current;
    const rubricMarks: RubricMark[] = RUBRIC_ELEMENTS.map((element) => ({
      element: element.id,
      unaided: Boolean(latest.marks[element.id]),
      note: (latest.notes[element.id] ?? "").trim(),
    }));
    // Scoring is a change to the draft: the record is saved with it, and the
    // moment is counted as activity.
    const scope = scopeRef.current;
    const at = Date.now();
    commitForm({
      ...formRef.current,
      practice: recordActivity(formRef.current.practice, lastActivityRef.current, at),
    });
    lastActivityRef.current = at;
    commitRecord(
      scoreRubric({
        marks: rubricMarks,
        unanswered: latest.unanswered,
        nextEvidence: latest.nextEvidence,
      }),
    );
    setRecordStale(false);
    finalizeKeyRef.current = null;
    scope.dirty = true;
    scope.editSeq += 1;
    setUnsaved(true);
    scheduleAutosave();
  };

  const saveNow = async () => {
    const scope = scopeRef.current;
    if (!scope.loaded) return;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setError(null);
    await enqueueSave(scope, snapshotNow());
  };

  const finalize = async () => {
    setError(null);
    setNotice(null);
    const problem = finalizeProblem({
      scored: recordRef.current !== null,
      consent: form.context.consent,
      visibility: form.context.evidence_visibility,
      observedAt: form.context.observed_at,
    });
    if (problem) {
      setError(problem.message);
      return;
    }
    const scope = scopeRef.current;
    if (!scope.loaded || !blueprintId) return;
    setFinalizing(true);
    try {
      const saved = await flush();
      if (!saved) {
        setError("The draft could not be saved, so it was not finalized. Retry the save first.");
        return;
      }
      // One key per attempt: a retry after a lost response returns the one record.
      const key = (finalizeKeyRef.current ??= crypto.randomUUID());
      await api.finalizeProtocolAssessment(blueprintId, {
        session_id: scope.sessionId,
        case_key: caseKey,
        branch_id: branchId,
        reviewer_role: form.context.reviewer_role,
        observed_at: form.context.observed_at,
        consent: form.context.consent,
        evidence_visibility: form.context.evidence_visibility,
        decision_run_id: form.context.decision_run_id,
        expected_version: scope.version ?? undefined,
        request_key: key,
        ...(form.context.reviewer_role === "independent" && recorderCode.trim()
          ? { recorded_by: recorderCode.trim() } : {}),
        supersedes_id: amendingOf ? amendingOf.id : null,
      });
      finalizeKeyRef.current = null;
      const refreshed = await api.listProtocolAssessments(blueprintId, {
        session_id: scope.sessionId,
      });
      if (scopeRef.current === scope) {
        setAssessments(refreshed.items);
        setRecorderCode("");
        setAmending(false);
        setNotice("Finalized. The assessment is now read-only.");
      }
    } catch (failure) {
      setError(problemText(failure, "Could not finalize the assessment."));
    } finally {
      setFinalizing(false);
    }
  };

  const startAmend = () => {
    if (!current) return;
    // The amendment starts from the finalized answers, whatever the draft held.
    edit(() => formFromAssessment(current));
    setAmending(true);
  };

  const stopAmend = () => {
    // Back to what was finalized: the draft is made to say the same, so a reload
    // does not find an amendment that nobody is making.
    if (current) edit(() => formFromAssessment(current));
    setAmending(false);
  };

  const discardDraft = async () => {
    const scope = scopeRef.current;
    if (!scope.loaded || !blueprintId) return;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setConfirmDiscard(false);
    await chainRef.current;
    try {
      const cancelled = await api.cancelProtocolDraft(blueprintId, scope.sessionId, scope.caseKey);
      scope.version = cancelled.version;
    } catch (problem) {
      // No draft was ever saved: there is nothing on the server to cancel.
      if (!(problem instanceof ApiError && problem.code === "no_draft")) {
        setError(problemText(problem, "Could not discard the draft."));
        return;
      }
    }
    scope.dirty = false;
    scope.editSeq += 1;
    setUnsaved(false);
    commitForm(blankForm());
    commitRecord(null);
    setRecordStale(false);
    setAmending(false);
    setError(null);
    lastActivityRef.current = null;
    finalizeKeyRef.current = null;
    setSaveStatus({ kind: "idle" });
    setNotice("Draft discarded. Finalized assessments are unchanged.");
  };

  const joinTrial = async (trialId: string) => {
    if (!current || !blueprintId) return;
    setJoinError(null);
    try {
      await api.joinProtocolAssessmentToTrial(current.id, { trial_id: trialId });
      const refreshed = await api.listProtocolAssessments(blueprintId, {
        session_id: scopeRef.current.sessionId,
      });
      setAssessments(refreshed.items);
    } catch (problem) {
      setJoinError(problemText(problem, "Could not join the trial."));
    }
  };

  const close = async () => {
    const saved = await flush();
    if (!saved && scopeRef.current.dirty && !closeArmed) {
      // Do not drop an unsaved draft silently: the second press closes anyway.
      setCloseArmed(true);
      setError("The draft is not saved. Retry the save, or press Close again to leave without it.");
      return;
    }
    onClose();
  };

  const startedAt = form.practice.startedAt;
  const wall = elapsedMs(startedAt, now);

  return (
    <div
      className="drawer protocol-panel"
      role="dialog"
      aria-modal="true"
      aria-label="Field protocol"
      id="field-protocol"
      style={{ overflowY: "auto", maxHeight: "100vh" }}
    >
      <header className="drawer__head">
        <h2>Field experience protocol</h2>
        <button type="button" className="quiet small" onClick={() => void close()}>
          Close
        </button>
      </header>
      <p className="small muted">
        This is the operator's session record. AXIOM does not score the interview; it keeps the
        steps in order and the marks in one shape, so the record is not reconstructed from memory.
      </p>
      <p className="small" id="protocol-case">
        Case: <code>{caseKey}</code>
      </p>

      <div className="row protocol-status">
        <span
          id="protocol-save-state"
          role="status"
          aria-live="polite"
          className={`small ${saveStatus.kind === "failed" || saveStatus.kind === "conflict" ? "error-text" : "muted"}`}
          data-state={saveStatus.kind}
          data-unsaved={String(unsaved)}
        >
          {saveStatusLabel(saveStatus)}
        </span>
        {saveStatus.kind === "failed" && (
          <button
            id="protocol-retry-save"
            type="button"
            className="button button--quiet"
            onClick={() => void saveNow()}
          >
            Retry save
          </button>
        )}
        {(!loaded || saveStatus.kind === "conflict") && (
          <button
            id="reload-protocol"
            type="button"
            className="button button--quiet"
            onClick={() => void load()}
          >
            Reload session
          </button>
        )}
      </div>
      {saveStatus.kind === "failed" && (
        <p className="error-text small" role="alert" id="protocol-save-error">
          {saveStatus.message}
        </p>
      )}
      {saveStatus.kind === "conflict" && (
        <p className="error-text small" role="alert" id="protocol-save-error">
          {saveStatus.message}
        </p>
      )}

      {notice && (
        <p className="small" role="status" id="protocol-notice">
          {notice}
        </p>
      )}
      {error && (
        <p className="error-text" role="alert" id="protocol-error">
          {error}
        </p>
      )}

      {readOnly && current ? (
        <ProtocolAssessmentView
          current={current}
          superseded={earlier}
          steps={STEPS}
          trials={trials}
          onAmend={startAmend}
          onJoin={joinTrial}
          joinError={joinError}
        />
      ) : (
        <fieldset className="protocol-body" disabled={!loaded}>
          {amendingOf && (
            <div className="banner" role="status" id="protocol-amending" data-amends={amendingOf.id}>
              <p className="small">
                Amending the assessment recorded {new Date(amendingOf.recorded_at).toLocaleString()}.
                It stays on record as superseded; score again and finalize the amendment.
              </p>
              <button
                id="protocol-stop-amend"
                type="button"
                className="button button--quiet"
                onClick={stopAmend}
              >
                Stop amending (keep the finalized assessment)
              </button>
            </div>
          )}

          <section id="protocol-timing" aria-label="Session time and assistance" className="small">
            <p>
              Started: {startedAt ? new Date(startedAt).toLocaleString() : "not started (first edit)"}
              {" · "}
              Elapsed wall time:{" "}
              <span id="protocol-wall">{startedAt ? formatDuration(wall) : "not started"}</span>
              {" · "}
              Active study time:{" "}
              <span id="protocol-active">
                {startedAt ? formatDuration(form.practice.activeMs) : "not started"}
              </span>
              {" · "}
              Assistance received:{" "}
              <span id="protocol-assist-count">{form.practice.assistance.length}</span>
            </p>
            <p className="muted">
              Active time counts the gaps between edits, each capped at one minute.
            </p>
          </section>

          {STEPS.map((step) => (
            <label className="mini-field" key={step.id} htmlFor={`protocol-${step.id}`}>
              <span>
                {step.title}
                {step.required ? "" : " (only if a live trial is proposed)"}
              </span>
              <textarea
                id={`protocol-${step.id}`}
                rows={2}
                value={form.answers[step.id] ?? ""}
                onChange={(event) =>
                  edit((value) => ({
                    ...value,
                    answers: { ...value.answers, [step.id]: event.target.value },
                  }))
                }
              />
              <span className="small muted">{step.asks}</span>
            </label>
          ))}

          <ProtocolPracticeFields
            practice={form.practice}
            context={form.context}
            sources={sources}
            runs={runs}
            onPractice={(patch) =>
              edit((value) => ({ ...value, practice: { ...value.practice, ...patch } }))
            }
            onContext={(patch) =>
              edit((value) => ({ ...value, context: { ...value.context, ...patch } }), {
                invalidate: false,
              })
            }
          />

          <fieldset className="mini-field">
            <legend>6 · The three-minute explanation (at least 4/5 unaided, constraint correct)</legend>
            {RUBRIC_ELEMENTS.map((element) => (
              <div key={element.id} className="row">
                <label htmlFor={`rubric-${element.id}`}>
                  <input
                    id={`rubric-${element.id}`}
                    type="checkbox"
                    checked={Boolean(form.marks[element.id])}
                    onChange={(event) =>
                      edit((value) => ({
                        ...value,
                        marks: { ...value.marks, [element.id]: event.target.checked },
                      }))
                    }
                  />{" "}
                  {element.label}
                </label>
                <input
                  id={`rubric-note-${element.id}`}
                  type="text"
                  aria-label={`Note for ${element.label}`}
                  placeholder={element.asks}
                  value={form.notes[element.id] ?? ""}
                  onChange={(event) =>
                    edit((value) => ({
                      ...value,
                      notes: { ...value.notes, [element.id]: event.target.value },
                    }))
                  }
                />
              </div>
            ))}
          </fieldset>

          <label className="mini-field" htmlFor="protocol-unanswered">
            <span>Something the learner could not answer</span>
            <input
              id="protocol-unanswered"
              type="text"
              value={form.unanswered}
              onChange={(event) => edit((value) => ({ ...value, unanswered: event.target.value }))}
            />
          </label>
          <label className="mini-field" htmlFor="protocol-next-evidence">
            <span>The artifact or person that would settle it</span>
            <input
              id="protocol-next-evidence"
              type="text"
              value={form.nextEvidence}
              onChange={(event) =>
                edit((value) => ({ ...value, nextEvidence: event.target.value }))
              }
            />
          </label>
          <label className="mini-field" htmlFor="protocol-outcome">
            <span>7 · Commercial outcome (self-reported; kept separate from practice credit)</span>
            <select
              id="protocol-outcome"
              value={form.outcome}
              onChange={(event) => edit((value) => ({ ...value, outcome: event.target.value }))}
            >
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

          <div className="row">
            <button id="protocol-score" type="button" className="button" onClick={score}>
              Score the session
            </button>
            <button
              id="save-protocol"
              type="button"
              className="button button--quiet"
              disabled={!loaded || saveStatus.kind === "saving"}
              onClick={() => void saveNow()}
            >
              Save draft now
            </button>
            {!confirmDiscard ? (
              <button
                id="protocol-cancel-draft"
                type="button"
                className="button button--quiet"
                disabled={!loaded}
                onClick={() => setConfirmDiscard(true)}
              >
                Cancel draft
              </button>
            ) : (
              <span role="group" aria-label="Confirm discarding the draft" id="protocol-discard-confirm-group">
                <span className="small">Discard this draft? Finalized assessments stay.</span>{" "}
                <button
                  id="protocol-discard-confirm"
                  type="button"
                  className="button"
                  onClick={() => void discardDraft()}
                >
                  Discard draft
                </button>{" "}
                <button
                  id="protocol-discard-keep"
                  type="button"
                  className="button button--quiet"
                  onClick={() => setConfirmDiscard(false)}
                >
                  Keep draft
                </button>
              </span>
            )}
          </div>

          {recordStale && !record && (
            <p className="banner" role="status" id="protocol-stale">
              The saved record was scored against different answers. Score the session again before
              saving.
            </p>
          )}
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
                Commercial outcome (not practice credit): {form.outcome}
              </p>
              {form.context.reviewer_role === "independent" && <label>
                Recorder code (required for delayed transfer credit)
                <input id="protocol-recorder" autoComplete="off" maxLength={64} disabled={finalizing}
                  value={recorderCode} onChange={e => { setRecorderCode(e.currentTarget.value); finalizeKeyRef.current=null; }} />
                <span className="small muted">Use separate codes for the learner, recorder and assessor.
                  Enter the assessor code in Observer. Use codes, not names.</span>
              </label>}
              <div className="row">
                <button
                  id="protocol-finalize"
                  type="button"
                  className="button"
                  disabled={finalizing || !loaded}
                  onClick={() => void finalize()}
                >
                  {amendingOf ? "Finalize amendment" : "Finalize assessment"}
                </button>
              </div>
              <p className="small muted">
                Finalizing appends a dated assessment and makes it read-only. Reviewer role, consent
                and visibility are the operator's declaration.
              </p>
            </section>
          )}
        </fieldset>
      )}
    </div>
  );
}
