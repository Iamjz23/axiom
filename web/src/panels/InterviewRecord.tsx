import { useState } from "react";
import { api } from "../api/client";
import {
  canRecordSession,
  walkSummary,
  type FieldOverview,
  type InterviewCase,
} from "../domain/fieldRecords";
import { useBlueprint } from "../state/blueprint";
import { clockFields, clockProblem, whenLine } from "../domain/fieldForms";
import { AreaField, CheckField, ClockFields, Fieldset, SelectField, TextField } from "./fieldForm";

type Props = {
  blueprintId: string;
  overview: FieldOverview;
  recorder: string;
  onChange: (message: string) => void | Promise<void>;
  onError: (problem: unknown) => void;
};

type DraftCase = {
  kind: InterviewCase["kind"];
  basis: InterviewCase["basis"];
  case_ref: string;
  practice_statement: string | null;
  artifact_source_id: string | null;
  artifact_label: string | null;
  artifact_date: string | null;
  artifact_location: string | null;
  artifact_shareable: boolean | null;
  decision_owner: string | null;
  override_owner: string | null;
  terminal_disposition: string | null;
};

const CASE_KINDS: Array<{ value: InterviewCase["kind"]; label: string }> = [
  { value: "last_ordinary_release", label: "Last ordinary release" },
  { value: "last_hold", label: "Last difficult hold" },
  { value: "contrary_example", label: "A contrary example" },
];

/**
 * Session 1 of the human-study runbook, M2.1 and M2.4. The interviewer records what
 * the operator said: the last release, the last hold and who could override it, a
 * contrary example, the period, whose time is costly, what would stop a trial, and
 * (with permission only) one sentence of customer friction. For M2.4 it keeps the worker's
 * account and the acceptor's account of one exception, and a scoped unknown where they
 * differ. Nothing is marked verified here.
 */
export function InterviewRecord({ blueprintId, overview, recorder, onChange, onError }: Props) {
  const sources = useBlueprint((state) => state.sources);
  const people = overview.enrolments.filter((person) => {
    const cohort = overview.cohorts.find((entry) => entry.id === person.cohort_id);
    return cohort?.kind === "interview";
  });
  const [enrolmentId, setEnrolmentId] = useState("");
  const [at, setAt] = useState("");
  const [clockStart, setClockStart] = useState("");
  const [clockEnd, setClockEnd] = useState("");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [costly, setCostly] = useState("");
  const [stopErrors, setStopErrors] = useState("");
  const [friction, setFriction] = useState("");
  const [frictionBy, setFrictionBy] = useState("");
  const [cases, setCases] = useState<DraftCase[]>([]);

  const [kind, setKind] = useState<InterviewCase["kind"]>("last_ordinary_release");
  const [basis, setBasis] = useState<InterviewCase["basis"]>("observed_case");
  const [caseRef, setCaseRef] = useState("");
  const [practice, setPractice] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [artifactLabel, setArtifactLabel] = useState("");
  const [artifactDate, setArtifactDate] = useState("");
  const [artifactWhere, setArtifactWhere] = useState("");
  const [shareable, setShareable] = useState(false);
  const [owner, setOwner] = useState("");
  const [override, setOverride] = useState("");
  const [disposition, setDisposition] = useState("");

  const [accountInterview, setAccountInterview] = useState("");
  const [accountPerson, setAccountPerson] = useState("");
  const [accountRole, setAccountRole] = useState<"worker" | "acceptor">("worker");
  const [exceptionRef, setExceptionRef] = useState("");
  const [accountText, setAccountText] = useState("");
  const [accountDate, setAccountDate] = useState("");
  const [accountSource, setAccountSource] = useState("");

  const [workerAccount, setWorkerAccount] = useState("");
  const [acceptorAccount, setAcceptorAccount] = useState("");
  const [fields, setFields] = useState("");
  const [disagreeDate, setDisagreeDate] = useState("");
  const [nextObservation, setNextObservation] = useState("");
  const [scopedUnknown, setScopedUnknown] = useState("");

  const person = people.find((entry) => entry.id === enrolmentId);
  const gate = canRecordSession(person);
  const timeProblem = clockProblem(clockStart, clockEnd);
  const accounts = overview.interviews.flatMap((interview) => interview.accounts);

  const addCase = () => {
    setCases((current) => [
      ...current,
      {
        kind,
        basis,
        case_ref: caseRef,
        practice_statement: basis === "reported_practice" ? practice : null,
        artifact_source_id: basis === "observed_case" && sourceId ? sourceId : null,
        artifact_label: basis === "observed_case" && artifactLabel.trim() ? artifactLabel : null,
        artifact_date: basis === "observed_case" ? artifactDate || null : null,
        artifact_location: basis === "observed_case" && artifactWhere.trim() ? artifactWhere : null,
        artifact_shareable: basis === "observed_case" ? shareable : null,
        decision_owner: basis === "observed_case" ? owner : null,
        override_owner: override.trim() ? override : null,
        terminal_disposition: basis === "observed_case" ? disposition : null,
      },
    ]);
    setCaseRef("");
    setPractice("");
    setOwner("");
    setOverride("");
    setDisposition("");
    setArtifactLabel("");
    setSourceId("");
    setArtifactDate("");
    setArtifactWhere("");
    setShareable(false);
  };

  const submit = async () => {
    try {
      await api.recordInterview(blueprintId, {
        enrolment_id: enrolmentId,
        interviewed_at: at,
        period_start: periodStart,
        period_end: periodEnd,
        ...clockFields(clockStart, clockEnd),
        costly_time: costly,
        stop_errors: stopErrors,
        friction_statement: friction.trim() || null,
        friction_permitted_by: friction.trim() ? frictionBy : null,
        cases,
        recorded_by: recorder,
      });
      setCases([]);
      await onChange("Interview recorded. A correction is a new record that names this one.");
    } catch (problem) {
      onError(problem);
    }
  };

  const addAccount = async () => {
    try {
      await api.recordInterviewAccount(accountInterview, {
        enrolment_id: accountPerson,
        exception_ref: exceptionRef,
        account_role: accountRole,
        account: accountText,
        evidence_source_id: accountSource || null,
        evidence_date: accountDate,
        recorded_by: recorder,
      });
      setAccountText("");
      await onChange("Account recorded.");
    } catch (problem) {
      onError(problem);
    }
  };

  const addDisagreement = async () => {
    try {
      await api.recordAccountDisagreement(blueprintId, {
        worker_account_id: workerAccount,
        acceptor_account_id: acceptorAccount,
        fields: fields
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
        evidence_date: disagreeDate,
        next_observation: nextObservation,
        scoped_unknown: scopedUnknown,
        recorded_by: recorder,
      });
      await onChange("Disagreement recorded with its scoped unknown. Nothing is marked verified.");
    } catch (problem) {
      onError(problem);
    }
  };

  return (
    <div id="interview-record">
      <Fieldset id="interview-form" legend="Decision interview (session 1)">
        <SelectField
          id="interview-enrolment"
          label="Interviewee"
          value={enrolmentId}
          onChange={setEnrolmentId}
          placeholder="choose one"
          options={people.map((entry) => ({
            value: entry.id,
            label: `${entry.participant_label} (${entry.role}${entry.consent === "granted" ? "" : ", no consent"})`,
          }))}
        />
        {!gate.ok && enrolmentId && (
          <p id="interview-consent-note" role="status" className="small error-text">
            {gate.reason}
          </p>
        )}
        <TextField id="interview-at" label="Interviewed on" type="date" value={at} onChange={setAt} />
        <ClockFields idPrefix="interview" start={clockStart} end={clockEnd} onStart={setClockStart} onEnd={setClockEnd} problem={timeProblem} />
        <div className="two-up">
          <TextField id="interview-period-start" label="Period covered: from" type="date" value={periodStart} onChange={setPeriodStart} />
          <TextField id="interview-period-end" label="to" type="date" value={periodEnd} onChange={setPeriodEnd} />
        </div>
        <AreaField id="interview-costly" label="Whose time is costly" value={costly} onChange={setCostly} />
        <AreaField id="interview-stop-errors" label="Errors that would stop a trial" value={stopErrors} onChange={setStopErrors} />
        <AreaField id="interview-friction" label="One sentence of customer friction (only with permission)" value={friction} onChange={setFriction} />
        {friction.trim() && (
          <TextField id="interview-friction-by" label="Who permitted recording it" value={frictionBy} onChange={setFrictionBy} />
        )}

        <h4>Cases</h4>
        <SelectField id="case-kind" label="Which case" value={kind} onChange={(value) => setKind(value as InterviewCase["kind"])} options={CASE_KINDS} />
        <SelectField
          id="case-basis"
          label="Basis"
          value={basis}
          onChange={(value) => setBasis(value as InterviewCase["basis"])}
          options={[
            { value: "observed_case", label: "A case we looked at" },
            { value: "reported_practice", label: "A reported practice (not yet checked against a case)" },
          ]}
        />
        <TextField id="case-ref" label="Case reference (no customer names)" value={caseRef} onChange={setCaseRef} />
        {basis === "reported_practice" ? (
          <AreaField id="case-practice" label="What they said happens" value={practice} onChange={setPractice} />
        ) : (
          <>
            <SelectField
              id="case-source"
              label="Artifact in Sources (or describe it below)"
              value={sourceId}
              onChange={setSourceId}
              placeholder="none attached"
              options={sources.map((entry) => ({ value: entry.id, label: `${entry.title} v${entry.version}` }))}
            />
            <TextField id="case-artifact-label" label="Artifact, where it is described instead" value={artifactLabel} onChange={setArtifactLabel} />
            <TextField id="case-artifact-date" label="Artifact date" type="date" value={artifactDate} onChange={setArtifactDate} />
            <TextField id="case-artifact-location" label="Where the artifact lives" value={artifactWhere} onChange={setArtifactWhere} />
            <CheckField id="case-shareable" label="The artifact can be shared" checked={shareable} onChange={setShareable} />
            <TextField id="case-owner" label="Decision owner" value={owner} onChange={setOwner} />
            <TextField id="case-disposition" label="Terminal disposition" value={disposition} onChange={setDisposition} />
          </>
        )}
        {kind === "last_hold" && (
          <TextField id="case-override" label="Who could override it" value={override} onChange={setOverride} />
        )}
        <button id="case-add" type="button" className="button button--quiet" disabled={!caseRef.trim()} onClick={addCase}>
          Add this case
        </button>
        <ul id="interview-pending-cases" className="log-list">
          {cases.map((entry, index) => (
            <li key={`${entry.kind}-${index}`} data-pending-case={entry.kind}>
              {entry.kind.replace(/_/g, " ")}: {entry.case_ref} ({entry.basis.replace("_", " ")})
            </li>
          ))}
        </ul>
        <button
          id="interview-submit"
          type="button"
          className="button"
          disabled={!recorder.trim() || !gate.ok || timeProblem !== null || !at || !periodStart || !periodEnd || !costly.trim() || !stopErrors.trim()}
          onClick={() => void submit()}
        >
          Record the interview
        </button>
      </Fieldset>

      <ul id="interview-list" className="log-list">
        {overview.interviews.map((interview) => {
          const walk = walkSummary(interview);
          return (
            <li key={interview.id} data-interview={interview.id} data-current={interview.current ? "yes" : "no"}>
              {whenLine(interview.interviewed_at, interview.started_clock, interview.ended_clock)} · {interview.period_start} to {interview.period_end}
              {interview.current ? "" : " · superseded"} · ordinary release {walk.ordinary ? "walkable" : "not walkable"}, hold{" "}
              {walk.hold ? "walkable" : "not walkable"}
              {walk.reportedOnly ? `, ${walk.reportedOnly} reported practice(s) not yet checked` : ""}
              <ul>
                {interview.cases.map((entry) => (
                  <li key={entry.id} data-case-kind={entry.kind} data-case-basis={entry.basis}>
                    {entry.kind.replace(/_/g, " ")}: {entry.case_ref} · {entry.status}
                    {entry.terminal_disposition ? ` · ${entry.decision_owner} · ${entry.terminal_disposition}` : ""}
                    {entry.override_owner ? ` · override: ${entry.override_owner}` : ""}
                    {entry.artifact_source_id ? ` · source v${entry.artifact_source_version}` : ""}
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
        {!overview.interviews.length && <li className="hint">No interview recorded yet.</li>}
      </ul>

      <Fieldset id="account-form" legend="Two accounts of one exception (M2.4)">
        <SelectField
          id="account-interview"
          label="Recorded in interview"
          value={accountInterview}
          onChange={setAccountInterview}
          placeholder="choose one"
          options={overview.interviews.map((entry) => ({ value: entry.id, label: `${entry.interviewed_at.slice(0, 10)} (${entry.id.slice(-4)})` }))}
        />
        <SelectField
          id="account-role"
          label="Whose account"
          value={accountRole}
          onChange={(value) => setAccountRole(value as "worker" | "acceptor")}
          options={[
            { value: "worker", label: "The person doing the work" },
            { value: "acceptor", label: "The person accepting the output" },
          ]}
        />
        <SelectField
          id="account-person"
          label="Person"
          value={accountPerson}
          onChange={setAccountPerson}
          placeholder="choose one"
          options={people.map((entry) => ({
            value: entry.id,
            label: `${entry.participant_label} (${entry.role})`,
          }))}
        />
        {accountPerson && (
          <p className="small muted" id="account-person-consent">
            Consent:{" "}
            {(people.find((p) => p.id === accountPerson)?.consent ?? "not_recorded").replace("_", " ")}
          </p>
        )}
        <TextField id="account-exception" label="The exception" value={exceptionRef} onChange={setExceptionRef} />
        <AreaField id="account-text" label="Their account" value={accountText} onChange={setAccountText} />
        <TextField id="account-date" label="Evidence date" type="date" value={accountDate} onChange={setAccountDate} />
        <SelectField
          id="account-source"
          label="Supporting source"
          value={accountSource}
          onChange={setAccountSource}
          placeholder="none"
          options={sources.map((entry) => ({ value: entry.id, label: `${entry.title} v${entry.version}` }))}
        />
        <button
          id="account-submit"
          type="button"
          className="button"
          disabled={!recorder.trim() || !accountInterview || !accountPerson || !exceptionRef.trim() || !accountText.trim() || !accountDate}
          onClick={() => void addAccount()}
        >
          Record the account
        </button>
      </Fieldset>

      <Fieldset id="disagreement-form" legend="Where the two accounts differ">
        <SelectField
          id="disagree-worker"
          label="Worker's account"
          value={workerAccount}
          onChange={setWorkerAccount}
          placeholder="choose one"
          options={accounts
            .filter((entry) => entry.account_role === "worker")
            .map((entry) => ({ value: entry.id, label: `${entry.exception_ref}: ${entry.account.slice(0, 40)}` }))}
        />
        <SelectField
          id="disagree-acceptor"
          label="Acceptor's account"
          value={acceptorAccount}
          onChange={setAcceptorAccount}
          placeholder="choose one"
          options={accounts
            .filter((entry) => entry.account_role === "acceptor")
            .map((entry) => ({ value: entry.id, label: `${entry.exception_ref}: ${entry.account.slice(0, 40)}` }))}
        />
        <TextField id="disagree-fields" label="Fields they differ on (comma separated)" value={fields} onChange={setFields} />
        <TextField id="disagree-date" label="Evidence date" type="date" value={disagreeDate} onChange={setDisagreeDate} />
        <AreaField id="disagree-next" label="The next observation" value={nextObservation} onChange={setNextObservation} />
        <AreaField id="disagree-unknown" label="What stays unknown, and for which cases" value={scopedUnknown} onChange={setScopedUnknown} />
        <button
          id="disagree-submit"
          type="button"
          className="button"
          disabled={!recorder.trim() || !workerAccount || !acceptorAccount || !fields.trim() || !disagreeDate || !nextObservation.trim() || !scopedUnknown.trim()}
          onClick={() => void addDisagreement()}
        >
          Record the disagreement
        </button>
      </Fieldset>

      <ul id="exception-list" className="log-list">
        {overview.exceptions.map((entry) => (
          <li key={entry.exception_ref} data-exception={entry.exception_ref} data-status={entry.status}>
            <strong>{entry.exception_ref}</strong>: {entry.status}
            {entry.worker_accounts.map((account) => (
              <p key={account.id} className="small" data-account-role="worker">
                Worker: {account.account}
              </p>
            ))}
            {entry.acceptor_accounts.map((account) => (
              <p key={account.id} className="small" data-account-role="acceptor">
                Acceptor: {account.account}
              </p>
            ))}
            {entry.disagreements.map((item) => (
              <p key={item.id} className="small" data-scoped-unknown>
                Differs on {item.fields.join(", ")}. Unknown: {item.scoped_unknown}. Next: {item.next_observation}
              </p>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}
