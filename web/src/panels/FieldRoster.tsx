import { useState } from "react";
import { api } from "../api/client";
import {
  COHORT_KINDS,
  ROLES,
  type CohortKind,
  type Consent,
  type EnrolmentRole,
  type FieldOverview,
} from "../domain/fieldRecords";
import { AreaField, CheckField, Fieldset, SelectField, TextField } from "./fieldForm";

type Props = {
  blueprintId: string;
  overview: FieldOverview;
  recorder: string;
  onChange: (message: string) => void | Promise<void>;
  onError: (problem: unknown) => void;
};

/**
 * Cohorts and enrolments. A cohort fixes who counts, the window, the grader and the
 * criteria before anyone is enrolled. Everyone approached is a row, including the
 * person who said no: a refusal is recorded here and stays in every denominator.
 */
export function FieldRoster({ blueprintId, overview, recorder, onChange, onError }: Props) {
  const [kind, setKind] = useState<CohortKind>("learning");
  const [name, setName] = useState("");
  const [eligibility, setEligibility] = useState("");
  const [definition, setDefinition] = useState("");
  const [window, setWindow] = useState("");
  const [delay, setDelay] = useState("7");
  const [grader, setGrader] = useState("");
  const [criteria, setCriteria] = useState("");
  const [plan, setPlan] = useState("");

  const [cohortId, setCohortId] = useState("");
  const [role, setRole] = useState<EnrolmentRole>("learner");
  const [label, setLabel] = useState("");
  const [consent, setConsent] = useState<Consent>("granted");
  const [scope, setScope] = useState("");
  const [eligible, setEligible] = useState<"eligible" | "ineligible" | "unknown">("eligible");
  const [reason, setReason] = useState("");
  const [caseKey, setCaseKey] = useState("");
  const [arm, setArm] = useState("");
  const [synthetic, setSynthetic] = useState(false);

  const [eventPerson, setEventPerson] = useState("");
  const [eventKind, setEventKind] = useState("did_not_return");
  const [eventNote, setEventNote] = useState("");

  const chosen = overview.cohorts.find((entry) => entry.id === cohortId);

  const createCohort = async () => {
    try {
      await api.createFieldCohort(blueprintId, {
        kind,
        name,
        eligibility_rule: eligibility,
        definition,
        observation_window: window,
        declared_delay_days: kind === "learning" ? Number(delay) : null,
        grader,
        criteria,
        comparison_plan: plan.trim() || null,
        counterbalanced: plan.trim().length > 0,
        declared_by: recorder,
      });
      setName("");
      await onChange("Cohort fixed. Its definition cannot be edited; it was set before any outcome.");
    } catch (problem) {
      onError(problem);
    }
  };

  const enrol = async () => {
    try {
      await api.createFieldEnrolment(blueprintId, {
        cohort_id: cohortId,
        role,
        participant_label: label,
        consent,
        consent_scope: consent === "granted" ? scope : null,
        eligibility: eligible,
        eligibility_reason: eligible === "eligible" ? null : reason,
        assignment_arm: arm || null,
        synthetic,
        case_key: role === "learner" && caseKey.trim() ? caseKey.trim() : null,
        recorded_by: recorder,
      });
      setLabel("");
      await onChange(
        consent === "granted"
          ? "Enrolled."
          : "Recorded. This person is counted in the cohort but no session is recorded for them.",
      );
    } catch (problem) {
      onError(problem);
    }
  };

  const recordEvent = async () => {
    try {
      await api.recordEnrolmentEvent(eventPerson, { kind: eventKind, note: eventNote, recorded_by: recorder });
      setEventNote("");
      await onChange("Recorded. The person stays counted.");
    } catch (problem) {
      onError(problem);
    }
  };

  return (
    <div id="field-roster">
      <Fieldset id="field-cohort-form" legend="1 · Fix the cohort before anyone is enrolled">
        <SelectField
          id="cohort-kind"
          label="What it is for"
          value={kind}
          onChange={(value) => setKind(value as CohortKind)}
          options={COHORT_KINDS}
        />
        <TextField id="cohort-name" label="Name" value={name} onChange={setName} />
        <AreaField id="cohort-eligibility" label="Who is eligible" value={eligibility} onChange={setEligibility} />
        <AreaField id="cohort-definition" label="Cohort definition (before any outcome)" value={definition} onChange={setDefinition} />
        <TextField id="cohort-window" label="Observation window" value={window} onChange={setWindow} />
        {kind === "learning" && (
          <TextField id="cohort-delay" label="Declared return delay (days)" type="number" value={delay} onChange={setDelay} />
        )}
        <TextField id="cohort-grader" label="Who grades" value={grader} onChange={setGrader} />
        <AreaField id="cohort-criteria" label="Criteria, fixed now" value={criteria} onChange={setCriteria} />
        <AreaField
          id="cohort-plan"
          label="Comparison plan (only if counterbalancing current tool and v4)"
          value={plan}
          onChange={setPlan}
        />
        <button id="cohort-submit" type="button" className="button" onClick={() => void createCohort()}>
          Fix cohort
        </button>
      </Fieldset>

      <ul id="field-cohort-list" className="log-list">
        {overview.cohorts.map((entry) => (
          <li key={entry.id} data-cohort={entry.id} data-kind={entry.kind}>
            <strong>{entry.name}</strong> ({entry.kind.replace("_", " ")}
            {entry.declared_delay_days ? `, return after ${entry.declared_delay_days} days` : ""}). Graded by{" "}
            {entry.grader}. {entry.criteria}
          </li>
        ))}
        {!overview.cohorts.length && <li className="hint">No cohort yet. Fix one before enrolling anyone.</li>}
      </ul>

      <Fieldset id="field-enrol-form" legend="2 · Enrol, or record the refusal">
        <SelectField
          id="enrol-cohort"
          label="Cohort"
          value={cohortId}
          onChange={setCohortId}
          placeholder="choose one"
          options={overview.cohorts.map((entry) => ({ value: entry.id, label: entry.name }))}
        />
        <SelectField id="enrol-role" label="Role" value={role} onChange={(value) => setRole(value as EnrolmentRole)} options={ROLES} />
        <TextField id="enrol-label" label="Initials (no customer names)" value={label} onChange={setLabel} />
        <SelectField
          id="enrol-consent"
          label="Consent"
          value={consent}
          onChange={(value) => setConsent(value as Consent)}
          options={[
            { value: "granted", label: "Granted" },
            { value: "declined", label: "Declined (the refusal is recorded)" },
            { value: "not_recorded", label: "Not recorded yet" },
          ]}
        />
        {consent === "granted" && (
          <AreaField id="enrol-scope" label="What was explained is recorded, and why" value={scope} onChange={setScope} />
        )}
        <SelectField
          id="enrol-eligibility"
          label="Eligibility"
          value={eligible}
          onChange={(value) => setEligible(value as "eligible" | "ineligible" | "unknown")}
          options={[
            { value: "eligible", label: "Eligible" },
            { value: "ineligible", label: "Ineligible" },
            { value: "unknown", label: "Not yet known" },
          ]}
        />
        {eligible !== "eligible" && <TextField id="enrol-reason" label="Why" value={reason} onChange={setReason} />}
        {role === "learner" && (
          <TextField id="enrol-case" label="First case (links the learning record)" value={caseKey} onChange={setCaseKey} />
        )}
        {chosen?.counterbalanced && (
          <SelectField
            id="enrol-arm"
            label="Assigned order"
            value={arm}
            onChange={setArm}
            placeholder="choose one"
            options={[
              { value: "current_tool_first", label: "Current tool first" },
              { value: "v4_first", label: "v4 first" },
            ]}
          />
        )}
        <CheckField id="enrol-synthetic" label="Rehearsal participant (listed, never counted)" checked={synthetic} onChange={setSynthetic} />
        <button id="enrol-submit" type="button" className="button" disabled={!cohortId || !label.trim()} onClick={() => void enrol()}>
          {consent === "granted" ? "Enrol" : "Record this person"}
        </button>
      </Fieldset>

      <ul id="field-enrolment-list" className="log-list">
        {overview.enrolments.map((person) => (
          <li
            key={person.id}
            data-enrolment={person.id}
            data-consent={person.consent}
            data-synthetic={person.synthetic ? "yes" : "no"}
          >
            {person.participant_label} · {person.role.replace("_", " ")} · consent {person.consent.replace("_", " ")} ·{" "}
            {person.eligibility}
            {person.synthetic ? " · rehearsal" : ""}
            {person.events.map((event) => ` · ${event.kind.replace("_", " ")}`).join("")}
          </li>
        ))}
      </ul>

      <Fieldset id="field-event-form" legend="3 · Withdrew, did not come, did not return">
        <SelectField
          id="event-enrolment"
          label="Person"
          value={eventPerson}
          onChange={setEventPerson}
          placeholder="choose one"
          options={overview.enrolments.map((person) => ({ value: person.id, label: person.participant_label }))}
        />
        <SelectField
          id="event-kind"
          label="What happened"
          value={eventKind}
          onChange={setEventKind}
          options={[
            { value: "did_not_return", label: "Did not return (only after the declared date)" },
            { value: "unreachable", label: "Unreachable" },
            { value: "no_show", label: "Did not show" },
            { value: "withdrew", label: "Withdrew" },
          ]}
        />
        <TextField id="event-note" label="Note" value={eventNote} onChange={setEventNote} />
        <button id="event-submit" type="button" className="button" disabled={!eventPerson || !eventNote.trim()} onClick={() => void recordEvent()}>
          Record
        </button>
      </Fieldset>
    </div>
  );
}
