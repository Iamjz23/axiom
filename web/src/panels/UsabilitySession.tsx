import { useState } from "react";
import { api } from "../api/client";
import {
  USABILITY_TASKS,
  canRecordSession,
  usabilityOutcomeCheck,
  type FieldOverview,
  type TaskKey,
  type TaskResult,
  type UsabilityOutcome,
} from "../domain/fieldRecords";
import { clockFields, clockProblem, taskTimeProblem, whenLine } from "../domain/fieldForms";
import { AreaField, CheckField, ClockFields, Fieldset, SelectField, TextField } from "./fieldForm";

type Props = {
  blueprintId: string;
  overview: FieldOverview;
  recorder: string;
  onChange: (message: string) => void | Promise<void>;
  onError: (problem: unknown) => void;
};

type TaskDraft = {
  result: TaskResult;
  interventions: string;
  note: string;
  wrongTurn: string;
  errors: string;
  words: string;
  /** mm:ss into the session, or a timestamp; both or neither. */
  start: string;
  end: string;
};

const BLANK: TaskDraft = { result: "not_attempted", interventions: "0", note: "", wrongTurn: "", errors: "", words: "", start: "", end: "" };

/**
 * The usability-session instrument (handbook UX-11): a moderated session with a person
 * who did not build the app. It logs who they are (familiarity, device, accommodations),
 * the version and whether the data was seeded or field data, start and end, each of the
 * five tasks as completed, assisted, abandoned or not attempted, the first wrong turn,
 * errors and the participant's words, then a blind reviewer's answers. The session outcome
 * is what the facilitator observed; it cannot claim more than the task rows show.
 */
export function UsabilitySession({ blueprintId, overview, recorder, onChange, onError }: Props) {
  const people = overview.enrolments.filter((person) => {
    const cohort = overview.cohorts.find((entry) => entry.id === person.cohort_id);
    return cohort?.kind === "usability";
  });
  const [enrolmentId, setEnrolmentId] = useState("");
  const [role, setRole] = useState("unfamiliar_learner");
  const [facilitator, setFacilitator] = useState(recorder);
  const [familiarity, setFamiliarity] = useState("");
  const [device, setDevice] = useState("");
  const [accommodations, setAccommodations] = useState("");
  const [version, setVersion] = useState("");
  const [basis, setBasis] = useState<"seeded" | "field">("seeded");
  const [startedAt, setStartedAt] = useState("");
  const [endedAt, setEndedAt] = useState("");
  const [clockStart, setClockStart] = useState("");
  const [clockEnd, setClockEnd] = useState("");
  const [artifactRef, setArtifactRef] = useState("");
  const [active, setActive] = useState("");
  const [unaided, setUnaided] = useState(true);
  const [outcome, setOutcome] = useState<UsabilityOutcome>("assisted");
  const [tasks, setTasks] = useState<Record<TaskKey, TaskDraft>>(
    () => Object.fromEntries(USABILITY_TASKS.map((task) => [task.key, { ...BLANK }])) as Record<TaskKey, TaskDraft>,
  );

  const [reviewSession, setReviewSession] = useState("");
  const [reviewer, setReviewer] = useState("");
  const [blind, setBlind] = useState(true);
  const [decision, setDecision] = useState("");
  const [fact, setFact] = useState("");

  const person = people.find((entry) => entry.id === enrolmentId);
  const gate = canRecordSession(person);
  const results = Object.fromEntries(USABILITY_TASKS.map((task) => [task.key, tasks[task.key].result])) as Record<
    TaskKey,
    TaskResult
  >;
  const check = usabilityOutcomeCheck(outcome, unaided, results, artifactRef);
  const timeProblem = clockProblem(clockStart, clockEnd);
  const taskProblems = USABILITY_TASKS.map((task) => taskTimeProblem(tasks[task.key].start, tasks[task.key].end));
  const taskTimesOk = taskProblems.every((entry) => entry === null);

  const update = (key: TaskKey, patch: Partial<TaskDraft>) =>
    setTasks((current) => ({ ...current, [key]: { ...current[key], ...patch } }));

  const submit = async () => {
    try {
      await api.recordUsabilitySession(blueprintId, {
        enrolment_id: enrolmentId,
        participant_role: role,
        facilitator,
        prior_familiarity: familiarity,
        device,
        accommodations,
        app_version: version,
        data_basis: basis,
        started_at: startedAt,
        ended_at: endedAt || null,
        ...clockFields(clockStart, clockEnd),
        artifact_ref: artifactRef.trim() || null,
        active_minutes: active.trim() ? Number(active) : null,
        started_unaided: unaided,
        outcome,
        tasks: USABILITY_TASKS.filter((task) => tasks[task.key].result !== "not_attempted" || tasks[task.key].words.trim()).map(
          (task) => {
            const draft = tasks[task.key];
            return {
              task_key: task.key,
              result: draft.result,
              interventions: Number(draft.interventions) || 0,
              started_at: draft.start.trim() || null,
              ended_at: draft.end.trim() || null,
              intervention_note: draft.note.trim() || null,
              first_wrong_turn: draft.wrongTurn.trim() || null,
              errors: draft.errors.trim() || null,
              participant_words: draft.words.trim() || null,
            };
          },
        ),
        recorded_by: recorder,
      });
      await onChange("Session recorded as logged.");
    } catch (problem) {
      onError(problem);
    }
  };

  const review = async () => {
    try {
      await api.recordUsabilityReview(reviewSession, {
        enrolment_id: reviewer,
        blind_to_method: blind,
        decision_would_make: decision,
        fact_to_verify_first: fact,
        recorded_by: recorder,
      });
      await onChange("Artifact review recorded.");
    } catch (problem) {
      onError(problem);
    }
  };

  return (
    <div id="usability-session">
      <Fieldset id="usability-form" legend="Usability session (a person who did not build it)">
        <SelectField
          id="usability-enrolment"
          label="Participant"
          value={enrolmentId}
          onChange={setEnrolmentId}
          placeholder="choose one"
          options={people.map((entry) => ({ value: entry.id, label: `${entry.participant_label} (${entry.role.replace("_", " ")})` }))}
        />
        {!gate.ok && enrolmentId && (
          <p id="usability-consent-note" role="status" className="small error-text">
            {gate.reason}
          </p>
        )}
        <SelectField
          id="usability-role"
          label="Participant is"
          value={role}
          onChange={setRole}
          options={[
            { value: "domain_operator", label: "A domain operator" },
            { value: "unfamiliar_learner", label: "An unfamiliar learner" },
            { value: "buying_reviewer", label: "A buying reviewer" },
            { value: "hiring_reviewer", label: "A hiring reviewer" },
          ]}
        />
        <TextField id="usability-facilitator" label="Facilitator" value={facilitator} onChange={setFacilitator} />
        <TextField id="usability-familiarity" label="Prior familiarity" value={familiarity} onChange={setFamiliarity} />
        <TextField id="usability-device" label="Device" value={device} onChange={setDevice} />
        <TextField id="usability-accommodations" label="Accessibility accommodations (or none)" value={accommodations} onChange={setAccommodations} />
        <TextField id="usability-version" label="App version" value={version} onChange={setVersion} />
        <SelectField
          id="usability-basis"
          label="Data"
          value={basis}
          onChange={(value) => setBasis(value as "seeded" | "field")}
          options={[
            { value: "seeded", label: "Seeded example" },
            { value: "field", label: "Field data" },
          ]}
        />
        <div className="two-up">
          <TextField id="usability-start" label="Started" type="date" value={startedAt} onChange={setStartedAt} />
          <TextField id="usability-end" label="Ended" type="date" value={endedAt} onChange={setEndedAt} />
        </div>
        <ClockFields idPrefix="usability" start={clockStart} end={clockEnd} onStart={setClockStart} onEnd={setClockEnd} problem={timeProblem} />
        <TextField id="usability-active" label="Active minutes" type="number" value={active} onChange={setActive} />
        <TextField
          id="usability-artifact"
          label="The artifact they produced (free text: an export id or a file reference; required when completed)"
          value={artifactRef}
          onChange={setArtifactRef}
        />
        <CheckField id="usability-unaided" label="Started unaided from the landing screen" checked={unaided} onChange={setUnaided} />

        {USABILITY_TASKS.map((task, taskIndex) => {
          const draft = tasks[task.key];
          return (
            <div key={task.key} data-task={task.key} className="field-record-set">
              <strong className="small">{task.label}</strong>
              <SelectField
                id={`task-${task.key}-result`}
                label="Result"
                value={draft.result}
                onChange={(value) => update(task.key, { result: value as TaskResult })}
                options={[
                  { value: "not_attempted", label: "Not attempted" },
                  { value: "completed", label: "Completed" },
                  { value: "assisted", label: "Assisted" },
                  { value: "abandoned", label: "Abandoned" },
                ]}
              />
              {draft.result === "assisted" && (
                <>
                  <TextField
                    id={`task-${task.key}-interventions`}
                    label="Interventions"
                    type="number"
                    value={draft.interventions}
                    onChange={(value) => update(task.key, { interventions: value })}
                  />
                  <TextField
                    id={`task-${task.key}-note`}
                    label="What the facilitator did"
                    value={draft.note}
                    onChange={(value) => update(task.key, { note: value })}
                  />
                </>
              )}
              <div className="two-up">
                <TextField
                  id={`task-${task.key}-start`}
                  label="Task start (mm:ss or timestamp)"
                  placeholder="00:00"
                  value={draft.start}
                  onChange={(value) => update(task.key, { start: value })}
                />
                <TextField
                  id={`task-${task.key}-end`}
                  label="Task end (mm:ss or timestamp)"
                  placeholder="04:30"
                  value={draft.end}
                  onChange={(value) => update(task.key, { end: value })}
                />
              </div>
              {taskProblems[taskIndex] && (
                <p id={`task-${task.key}-time-problem`} role="status" className="small error-text">
                  {taskProblems[taskIndex]}
                </p>
              )}
              <TextField id={`task-${task.key}-wrong-turn`} label="First wrong turn" value={draft.wrongTurn} onChange={(value) => update(task.key, { wrongTurn: value })} />
              <TextField id={`task-${task.key}-errors`} label="Errors" value={draft.errors} onChange={(value) => update(task.key, { errors: value })} />
              <AreaField id={`task-${task.key}-words`} label="Their words" value={draft.words} onChange={(value) => update(task.key, { words: value })} />
            </div>
          );
        })}

        <SelectField
          id="usability-outcome"
          label="Outcome the facilitator observed"
          value={outcome}
          onChange={(value) => setOutcome(value as UsabilityOutcome)}
          options={[
            { value: "completed", label: "Completed" },
            { value: "assisted", label: "Assisted" },
            { value: "abandoned", label: "Abandoned" },
          ]}
        />
        {!check.ok && (
          <p id="usability-outcome-check" role="status" className="small error-text">
            {check.reason}
          </p>
        )}
        <button
          id="usability-submit"
          type="button"
          className="button"
          disabled={!gate.ok || !check.ok || timeProblem !== null || !taskTimesOk || !startedAt || !familiarity.trim() || !device.trim() || !accommodations.trim() || !version.trim()}
          onClick={() => void submit()}
        >
          Record the session
        </button>
      </Fieldset>

      <ul id="usability-list" className="log-list">
        {overview.usability.map((entry) => (
          <li key={entry.id} data-usability-session={entry.id} data-outcome={entry.outcome} data-current={entry.current ? "yes" : "no"}>
            {entry.participant_role.replace("_", " ")} · {whenLine(entry.started_at, entry.started_clock, entry.ended_clock)} · {entry.outcome} · {entry.device} · v{entry.app_version} · {entry.data_basis} data
            · {entry.started_unaided ? "started unaided" : "started with help"}
            {entry.artifact_ref ? ` · artifact: ${entry.artifact_ref}` : " · no artifact attached"}
            {entry.reviews.length ? ` · ${entry.reviews.length} artifact review(s)` : ""}
            <ul>
              {entry.tasks.map((task) => (
                <li key={task.task_key} data-task-result={task.result}>
                  {task.task_key.replace(/_/g, " ")}: {task.result}
                  {task.started_at && task.ended_at ? ` (${task.started_at} to ${task.ended_at})` : ""}
                  {task.interventions ? ` (${task.interventions} intervention(s))` : ""}
                  {task.participant_words ? ` — “${task.participant_words}”` : ""}
                </li>
              ))}
            </ul>
          </li>
        ))}
        {!overview.usability.length && <li className="hint">No usability session recorded yet.</li>}
      </ul>

      <Fieldset id="usability-review-form" legend="Review the artifact they produced">
        <SelectField
          id="usability-review-session"
          label="Session"
          value={reviewSession}
          onChange={setReviewSession}
          placeholder="choose one"
          options={overview.usability.map((entry) => ({ value: entry.id, label: `${entry.participant_role.replace("_", " ")} (${entry.id.slice(-4)})` }))}
        />
        {reviewSession && (
          <p id="usability-review-artifact" className="small">
            {overview.usability.find((entry) => entry.id === reviewSession)?.artifact_ref
              ? `Artifact to inspect: ${overview.usability.find((entry) => entry.id === reviewSession)?.artifact_ref}`
              : "This session has no artifact attached; the reviewer has nothing to inspect."}
          </p>
        )}
        <SelectField
          id="usability-reviewer"
          label="Reviewer (not the participant)"
          value={reviewer}
          onChange={setReviewer}
          placeholder="choose one"
          options={people.map((entry) => ({ value: entry.id, label: `${entry.participant_label} (${entry.role.replace("_", " ")})` }))}
        />
        <CheckField id="usability-review-blind" label="Blind to how the artifact was made" checked={blind} onChange={setBlind} />
        <AreaField id="usability-review-decision" label="Which decision would you make with this?" value={decision} onChange={setDecision} />
        <AreaField id="usability-review-fact" label="Which fact would you verify first?" value={fact} onChange={setFact} />
        <button
          id="usability-review-submit"
          type="button"
          className="button"
          disabled={!reviewSession || !reviewer || !decision.trim() || !fact.trim()}
          onClick={() => void review()}
        >
          Record the review
        </button>
      </Fieldset>
    </div>
  );
}
