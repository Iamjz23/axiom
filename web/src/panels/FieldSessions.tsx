import { useEffect, useMemo, useState } from "react";
import { sessionTimestamp } from "../shell/sessionTimestamp";
import { api, type Assessment, type ProtocolAssessment } from "../api/client";
import { listEngagements, listMeasurements, listReviews, type Engagement, type Measurement, type ReviewRow } from "../api/artifacts";
import {
  clockFields,
  clockProblem,
  confidenceProblem,
  firstDayInput,
  pickableArtifacts,
  pickableMeasurements,
  effectiveChoice,
  pretestChoices,
} from "../domain/fieldForms";
import {
  PROOF_OUTCOMES,
  PROOF_SPEAKER,
  TRANSFER_CHANGE_KINDS,
  canRecordSession,
  proofSupport,
  type FieldEnrolment,
  type FieldOverview,
  type ProofDestination,
  type ProofOutcome,
  type TransferChangeKind,
} from "../domain/fieldRecords";
import { CommercialArtifactForm } from "./CommercialArtifactForm";
import { TransferAttestation } from "./TransferAttestation";
import { AreaField, CheckField, ClockFields, Fieldset, SelectField, TextField } from "./fieldForm";

type Props = {
  blueprintId: string;
  overview: FieldOverview;
  recorder: string;
  onChange: (message: string) => void | Promise<void>;
  onError: (problem: unknown) => void;
};

function peopleOf(overview: FieldOverview, kinds: string[], roles?: string[]): FieldEnrolment[] {
  return overview.enrolments.filter((person) => {
    const cohort = overview.cohorts.find((entry) => entry.id === person.cohort_id);
    return Boolean(cohort && kinds.includes(cohort.kind)) && (!roles || roles.includes(person.role));
  });
}

function personOptions(people: FieldEnrolment[]) {
  return people.map((person) => ({
    value: person.id,
    label: `${person.participant_label} (${person.role.replace("_", " ")})${person.consent === "granted" ? "" : ` - consent ${person.consent.replace("_", " ")}`}`,
  }));
}

const orNull = (value: string): string | null => (value.trim() ? value.trim() : null);

/** The computer's clock need not be the session's. Require confirmation
 * again after changing the learner, linked case, date or clock pair. */
function useSessionClock(prefix:string,day:string,start:string,end:string,person:string,caseKey:string){
  const [accepted,accept]=useState<object|null>(null);
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const match=useMemo(()=>zone ? sessionTimestamp(day,start,end) : null,
    [day,start,end,zone,person,caseKey]);
  const exact=match && accepted===match;
  const field=!day || !start || !end ?
    <p className="hint">For a delayed assessment, enter both local clocks and confirm the time zone.</p> :
    clockProblem(start,end) ? null : !match ?
    <p className="hint" id={prefix+"-zone-problem"} role="status">This time is missing, repeated or crosses an offset change in {zone || "the local time zone"}. Timing checks will use the date only.</p> :
    <>
      <CheckField id={prefix+"-confirm-zone"} label={"I confirm these clocks used "+zone+" (UTC"+match.offset+") on "+day}
        checked={!!exact} onChange={yes=>accept(yes?match:null)}/>
      {!exact && <p className="hint">Without confirmation the date alone cannot establish the delay.</p>}
    </>;
  return {stamp:exact && match ? match.stamp : day,field,clear:()=>accept(null)};
}

/**
 * The four sessions the runbook names that had no form: a first-day study (M7.2), a
 * return on a different case (M7.3), a field-use decision (M8.1) and a destination
 * proof (M8.2). Each one records what a person did or said. A decline, a silence and a
 * missing answer are first-class outcomes here: none is padded into a pass, and a person
 * who refused is never offered a session. The server stays the authority on every rule.
 */
export function FieldSessions({ blueprintId, overview, recorder, onChange, onError }: Props) {
  // First day.
  const learners = peopleOf(overview, ["learning"], ["learner"]);
  const [fdPerson, setFdPerson] = useState("");
  const [fdCase, setFdCase] = useState("");
  const [fdStart, setFdStart] = useState("");
  const [fdClockStart, setFdClockStart] = useState("");
  const [fdClockEnd, setFdClockEnd] = useState("");
  const [fdConfidence, setFdConfidence] = useState("");
  const [fdAssessment, setFdAssessment] = useState("");
  const [fdPretest, setFdPretest] = useState("");
  const [fdAssessments, setFdAssessments] = useState<ProtocolAssessment[]>([]);
  const [fdPretests, setFdPretests] = useState<Assessment[]>([]);
  const [fdWhole, setFdWhole] = useState("");
  const [fdExplain, setFdExplain] = useState("");
  const [fdPractitioner, setFdPractitioner] = useState(true);
  const [fdHelp, setFdHelp] = useState("");
  const [fdOmissions, setFdOmissions] = useState("");

  // Return.
  const [trPerson, setTrPerson] = useState("");
  const [trFirst, setTrFirst] = useState("");
  const [trCase, setTrCase] = useState("");
  const [trAt, setTrAt] = useState("");
  const [trClockStart, setTrClockStart] = useState("");
  const [trClockEnd, setTrClockEnd] = useState("");
  const [trKey, setTrKey] = useState(false);
  const [trHints, setTrHints] = useState("");
  const [trSurface, setTrSurface] = useState("");
  const [trResource, setTrResource] = useState("");
  const [trAuthority, setTrAuthority] = useState("");
  const [trLatency, setTrLatency] = useState("");
  const [trReasoning, setTrReasoning] = useState("");
  const [trHold, setTrHold] = useState<"yes" | "no" | "not_applicable">("not_applicable");
  const [trAssessment, setTrAssessment] = useState("");
  const [assessments, setAssessments] = useState<ProtocolAssessment[]>([]);

  // What changed after one failed transfer.
  const [tcTransfer, setTcTransfer] = useState("");
  const [tcKind, setTcKind] = useState<TransferChangeKind>("teaching");
  const [tcWhat, setTcWhat] = useState("");

  // Use decision.
  const operators = peopleOf(overview, ["field_use"], ["operator", "lead", "other"]);
  const [udPerson, setUdPerson] = useState("");
  const [udOn, setUdOn] = useState("");
  const [udClockStart, setUdClockStart] = useState("");
  const [udClockEnd, setUdClockEnd] = useState("");
  const [udDecision, setUdDecision] = useState<"bounded_trial" | "declined" | "no_access">("declined");
  const [udRef, setUdRef] = useState("");
  const [udCorrections, setUdCorrections] = useState("");
  const [udTrial, setUdTrial] = useState("");
  const [udRefusal, setUdRefusal] = useState("");
  const [udMissing, setUdMissing] = useState("");
  const [udMissingWhy, setUdMissingWhy] = useState("");
  const [udHeld, setUdHeld] = useState("");

  // Destination proof.
  const speakers = peopleOf(overview, ["destination"]);
  const [dpPerson, setDpPerson] = useState("");
  const [dpDestination, setDpDestination] = useState<ProofDestination>("pilot");
  const [dpOutcome, setDpOutcome] = useState<ProofOutcome>("declined");
  const [dpArtifact, setDpArtifact] = useState("");
  const [dpMeasurement, setDpMeasurement] = useState("");
  const [dpOn, setDpOn] = useState("");
  const [dpClockStart, setDpClockStart] = useState("");
  const [dpClockEnd, setDpClockEnd] = useState("");
  const [engagements, setEngagements] = useState<Engagement[]>([]);
  const [measurements, setMeasurements] = useState<Measurement[]>([]);
  const [measurementReviews, setMeasurementReviews] = useState<Record<string, ReviewRow[]>>({});
  const [dpNote, setDpNote] = useState("");
  const [dpScope, setDpScope] = useState("");
  const [dpBasis, setDpBasis] = useState("");
  const [dpLocation, setDpLocation] = useState("");

  // A transfer is graded only by a finalized protocol assessment of that case, so the
  // form offers the ones that exist for the case typed above instead of a typed result.
  const trCaseKey = trCase.trim();
  useEffect(() => {
    let live = true;
    if (!trCaseKey) {
      setAssessments([]);
      return;
    }
    void api
      .listProtocolAssessments(blueprintId, { case_key: trCaseKey })
      .then((result) => {
        if (live) setAssessments(result.items.filter((item) => item.current));
      })
      .catch(() => {
        if (live) setAssessments([]);
      });
    return () => {
      live = false;
    };
  }, [blueprintId, trCaseKey]);

  // The first-day pass is read from a finalized protocol assessment of the case and the pretest from a
  // recorded pretest of it, so the form offers the ones that exist for the case typed above.
  const fdCaseKey = fdCase.trim();
  useEffect(() => {
    let live = true;
    setFdAssessment("");
    setFdPretest("");
    if (!fdCaseKey) {
      setFdAssessments([]);
      setFdPretests([]);
      return;
    }
    void api
      .listProtocolAssessments(blueprintId, { case_key: fdCaseKey })
      .then((result) => live && setFdAssessments(result.items.filter((item) => item.current)))
      .catch(() => live && setFdAssessments([]));
    void api
      .listAssessments(blueprintId, { case_key: fdCaseKey })
      .then((result) => live && setFdPretests(result.items))
      .catch(() => live && setFdPretests([]));
    return () => {
      live = false;
    };
  }, [blueprintId, fdCaseKey]);

  // The buyer's and the reviewer's own records, and the operator's typed measurements, that a proof is read from.
  const [artifactTick, setArtifactTick] = useState(0);
  useEffect(() => {
    let live = true;
    void Promise.all([listEngagements(blueprintId, "buyer"), listEngagements(blueprintId, "career")])
      .then(([buyer, career]) => live && setEngagements([...buyer.items, ...career.items]))
      .catch(() => live && setEngagements([]));
    void api
      .listTrials(blueprintId)
      .then((trials) => Promise.all(trials.items.map((trial) => listMeasurements(trial.id).catch(() => ({ items: [] as Measurement[] })))))
      .then(async (lists) => {
        const observed = lists.flatMap((list) => list.items).filter((item) => item.status === "observed");
        // Only a figure an independent reviewer reproduced can back a process result, so read the reviews.
        const standing = await Promise.all(
          observed.map(async (item) => [item.id, (await listReviews(blueprintId, "trial_measurement", item.id).catch(() => ({ items: [] as ReviewRow[] }))).items] as const),
        );
        if (live) {
          setMeasurements(observed);
          setMeasurementReviews(Object.fromEntries(standing));
        }
      })
      .catch(() => live && setMeasurements([]));
    return () => {
      live = false;
    };
  }, [blueprintId, artifactTick, overview]);

  const failedTransfers = overview.transfers.filter(
    (entry) => entry.current && entry.result === "not passed",
  );
  const firstDays = overview.first_day.filter(
    (entry) => entry.current && entry.enrolment_id === trPerson,
  );
  const support = proofSupport(dpOutcome);
  const dpSpeaker = speakers.find((person) => person.id === dpPerson);
  const pickable = pickableArtifacts(
    dpOutcome,
    dpSpeaker?.synthetic ?? false,
    engagements,
    overview.destination_proofs,
    dpPerson,
  );
  const verifiedMeasurements = pickableMeasurements(measurements, measurementReviews);
  const fdLearner = learners.find((person) => person.id === fdPerson);
  const pretests = pretestChoices(fdPretests, fdLearner?.participant_label ?? "", fdStart, overview.first_day, fdPerson);
  const dpArtifactChoice = effectiveChoice(dpArtifact, pickable);
  const dpMeasurementChoice = effectiveChoice(dpMeasurement, verifiedMeasurements);
  const fdPretestChoice = effectiveChoice(fdPretest, pretests);
  const fdTimeProblem = clockProblem(fdClockStart, fdClockEnd);
  const trTimeProblem = clockProblem(trClockStart, trClockEnd);
  const firstClock=useSessionClock("fd",fdStart,fdClockStart,fdClockEnd,fdPerson,fdCase);
  const returnClock=useSessionClock("tr",trAt,trClockStart,trClockEnd,trPerson,trFirst+":"+trCase);
  const udTimeProblem = clockProblem(udClockStart, udClockEnd);
  const dpTimeProblem = clockProblem(dpClockStart, dpClockEnd);
  const fdConfidenceProblem = confidenceProblem(fdConfidence);
  const outcomes = PROOF_OUTCOMES[dpDestination];

  const run = async (action: () => Promise<unknown>, message: string) => {
    try {
      await action();
      await onChange(message);
    } catch (problem) {
      onError(problem);
    }
  };

  const gate = (id: string, pool: FieldEnrolment[]) =>
    canRecordSession(pool.find((person) => person.id === id));

  const fdGate = gate(fdPerson, learners);
  const trGate = gate(trPerson, learners);
  const udGate = gate(udPerson, operators);
  const dpGate = gate(dpPerson, speakers);
  const needsRecorder = !recorder.trim();

  return (
    <div id="field-sessions">
      <Fieldset id="first-day-form" legend="First-day session (learning cohort)">
        <SelectField
          id="fd-person"
          label="Learner"
          value={fdPerson}
          onChange={setFdPerson}
          options={personOptions(learners)}
          placeholder="Choose a learner"
        />
        {fdPerson && !fdGate.ok && <p className="hint" id="fd-gate">{fdGate.reason}</p>}
        <TextField id="fd-case" label="Case" value={fdCase} onChange={setFdCase} />
        <TextField id="fd-started" label="Started on" type="date" value={fdStart} onChange={setFdStart} />
        <ClockFields idPrefix="fd" start={fdClockStart} end={fdClockEnd} onStart={setFdClockStart} onEnd={setFdClockEnd} problem={fdTimeProblem} />
        {firstClock.field}
        <SelectField
          id="fd-assessment"
          label="Graded protocol assessment of this case (blank leaves the day not graded)"
          value={fdAssessment}
          onChange={setFdAssessment}
          options={fdAssessments.map((item) => ({
            value: item.id,
            label: `${item.case_key}, ${item.observed_at.slice(0, 10)}, ${item.reviewer_role}`,
          }))}
          placeholder={fdCaseKey && !fdAssessments.length ? "No finalized assessment for this case" : "Not graded"}
        />
        <SelectField
          id="fd-pretest"
          label="Pretest of this case (blank records none)"
          value={fdPretestChoice}
          onChange={setFdPretest}
          options={pretests.map((item) => ({
            value: item.id,
            label: `${item.case_key}, score ${item.score ?? "not scored"}, ${item.created_at.slice(0, 10)}`,
          }))}
          placeholder={fdCaseKey && !pretests.length ? "No pretest of this learner recorded before this day" : "No pretest"}
        />
        <TextField
          id="fd-confidence"
          label="Learner's own confidence before the example was opened (0-100, blank if not taken)"
          type="number"
          value={fdConfidence}
          onChange={setFdConfidence}
        />
        {fdConfidenceProblem && (
          <p id="fd-confidence-problem" role="status" className="small error-text">
            {fdConfidenceProblem}
          </p>
        )}
        <TextField id="fd-whole" label="Whole session (minutes, blank if unknown)" type="number" value={fdWhole} onChange={setFdWhole} />
        <TextField id="fd-explain" label="Unaided explanation (minutes, blank if unknown)" type="number" value={fdExplain} onChange={setFdExplain} />
        <CheckField id="fd-practitioner" label="A practitioner prepared the unseen exception" checked={fdPractitioner} onChange={setFdPractitioner} />
        <TextField id="fd-help" label="Help used (comma separated, blank if none)" value={fdHelp} onChange={setFdHelp} />
        <AreaField id="fd-omissions" label="What the learner omitted (write 'none observed' if nothing)" value={fdOmissions} onChange={setFdOmissions} />
        <button
          id="fd-submit"
          type="button"
          className="button"
          disabled={
            needsRecorder || !fdGate.ok || !fdCase.trim() || !fdStart || !fdOmissions.trim() ||
            fdTimeProblem !== null || fdConfidenceProblem !== null
          }
          onClick={() =>
            void run(async () => {
              await api.recordFirstDay(
                blueprintId,
                firstDayInput({
                  enrolmentId: fdPerson,
                  caseKey: fdCase,
                  startedOn: firstClock.stamp,
                  startClock: fdClockStart,
                  endClock: fdClockEnd,
                  wholeMinutes: fdWhole,
                  explainMinutes: fdExplain,
                  confidence: fdConfidence,
                  assessmentId: fdAssessment,
                  pretestId: fdPretestChoice,
                  practitioner: fdPractitioner,
                  help: fdHelp,
                  omissions: fdOmissions,
                  recorder,
                }),
              );
              firstClock.clear();
              setFdCase("");
              setFdOmissions("");
              setFdConfidence("");
            }, "First-day session recorded. Its pass is read from an assessment, not typed here.")
          }
        >
          Record the first day
        </button>
      </Fieldset>

      <Fieldset id="transfer-form" legend="Return on a different case (transfer)">
        <SelectField
          id="tr-person"
          label="Learner"
          value={trPerson}
          onChange={(value) => {
            setTrPerson(value);
            setTrFirst("");
          }}
          options={personOptions(learners)}
          placeholder="Choose a learner"
        />
        {trPerson && !trGate.ok && <p className="hint" id="tr-gate">{trGate.reason}</p>}
        <SelectField
          id="tr-first"
          label="Their first-day record"
          value={trFirst}
          onChange={setTrFirst}
          options={firstDays.map((entry) => ({ value: entry.id, label: `${entry.case_key}, ${entry.started_at.slice(0, 10)}` }))}
          placeholder={trPerson && !firstDays.length ? "No first-day record yet" : "Choose the first day"}
        />
        <TextField id="tr-case" label="Transfer case (a different case)" value={trCase} onChange={setTrCase} />
        <TextField id="tr-at" label="Attempted on" type="date" value={trAt} onChange={setTrAt} />
        <ClockFields idPrefix="tr" start={trClockStart} end={trClockEnd} onStart={setTrClockStart} onEnd={setTrClockEnd} problem={trTimeProblem} />
        {returnClock.field}
        <CheckField id="tr-key" label="The earlier answer key was shown" checked={trKey} onChange={setTrKey} />
        <TextField id="tr-hints" label="Hints used (blank if none)" value={trHints} onChange={setTrHints} />
        <TextField id="tr-surface" label="What changed: industry surface" value={trSurface} onChange={setTrSurface} />
        <TextField id="tr-resource" label="What changed: scarce resource" value={trResource} onChange={setTrResource} />
        <TextField id="tr-authority" label="What changed: authority" value={trAuthority} onChange={setTrAuthority} />
        <TextField id="tr-latency" label="Latency (minutes)" type="number" value={trLatency} onChange={setTrLatency} />
        <AreaField id="tr-reasoning" label="Their reasoning, in their words" value={trReasoning} onChange={setTrReasoning} />
        <SelectField
          id="tr-assessment"
          label="Graded protocol assessment of this case (blank leaves the return not graded)"
          value={trAssessment}
          onChange={setTrAssessment}
          options={assessments.map((item) => ({
            value: item.id,
            label: `${item.case_key}, ${item.observed_at.slice(0, 10)}, ${item.reviewer_role}`,
          }))}
          placeholder={trCaseKey && !assessments.length ? "No finalized assessment for this case" : "Not graded"}
        />
        <SelectField
          id="tr-hold"
          label="Justified hold"
          value={trHold}
          onChange={(value) => setTrHold(value as "yes" | "no" | "not_applicable")}
          options={[
            { value: "yes", label: "Yes, the hold was justified" },
            { value: "no", label: "No, the hold was not justified" },
            { value: "not_applicable", label: "Not applicable" },
          ]}
        />
        <button
          id="tr-submit"
          type="button"
          className="button"
          disabled={
            needsRecorder || !trGate.ok || trTimeProblem !== null || !trFirst || !trCase.trim() || !trAt || !trSurface.trim() ||
            !trResource.trim() || !trAuthority.trim() || trLatency === "" || !trReasoning.trim()
          }
          onClick={() =>
            void run(async () => {
              await api.recordTransfer(blueprintId, {
                enrolment_id: trPerson,
                first_day_id: trFirst,
                transfer_case_key: trCase.trim(),
                attempted_at: returnClock.stamp,
                ...clockFields(trClockStart, trClockEnd),
                key_shown: trKey,
                hints_used: orNull(trHints),
                changed_surface: trSurface.trim(),
                changed_resource: trResource.trim(),
                changed_authority: trAuthority.trim(),
                latency_minutes: Number(trLatency),
                reasoning: trReasoning.trim(),
                justified_hold: trHold,
                protocol_assessment_id: trAssessment || null,
                recorded_by: recorder,
              });
              returnClock.clear();
              setTrCase("");
              setTrReasoning("");
              setTrAssessment("");
            }, "Return recorded. A nonreturn stays in the denominator and is recorded as an event, not here.")
          }
        >
          Record the return
        </button>
      </Fieldset>

      <TransferAttestation key={blueprintId} overview={overview} recorder={recorder} onChange={onChange} />

      <Fieldset id="transfer-change-form" legend="What changed after a failed return">
        <SelectField
          id="tc-transfer"
          label="Failed return"
          value={tcTransfer}
          onChange={setTcTransfer}
          options={failedTransfers.map((entry) => ({
            value: entry.id,
            label: `${entry.transfer_case_key}, ${entry.attempted_at.slice(0, 10)}${entry.changes?.length ? ` (${entry.changes.length} logged)` : ""}`,
          }))}
          placeholder={failedTransfers.length ? "Choose the failed return" : "No failed return to log"}
        />
        <SelectField
          id="tc-kind"
          label="What changed"
          value={tcKind}
          onChange={(value) => setTcKind(value as TransferChangeKind)}
          options={TRANSFER_CHANGE_KINDS}
        />
        <AreaField id="tc-what" label="Describe it (write 'nothing' if nothing changed)" value={tcWhat} onChange={setTcWhat} />
        <p className="small muted" id="tc-note">
          Only a return that did not pass takes a record. A return that is not graded, or that used a key or a hint,
          has no result to log a change against.
        </p>
        <button
          id="tc-submit"
          type="button"
          className="button"
          disabled={needsRecorder || !tcTransfer || !tcWhat.trim()}
          onClick={() =>
            void run(async () => {
              await api.recordTransferChange(tcTransfer, {
                change_kind: tcKind,
                what_changed: tcWhat.trim(),
                recorded_by: recorder,
              });
              setTcWhat("");
            }, "Change recorded against the failed return.")
          }
        >
          Record what changed
        </button>
      </Fieldset>

      <Fieldset id="use-decision-form" legend="Field-use decision (operator)">
        <SelectField
          id="ud-person"
          label="Operator"
          value={udPerson}
          onChange={setUdPerson}
          options={personOptions(operators)}
          placeholder="Choose an operator"
        />
        {udPerson && !udGate.ok && <p className="hint" id="ud-gate">{udGate.reason}</p>}
        <TextField id="ud-on" label="Decided on" type="date" value={udOn} onChange={setUdOn} />
        <ClockFields idPrefix="ud" start={udClockStart} end={udClockEnd} onStart={setUdClockStart} onEnd={setUdClockEnd} problem={udTimeProblem} />
        <SelectField
          id="ud-decision"
          label="Decision"
          value={udDecision}
          onChange={(value) => setUdDecision(value as typeof udDecision)}
          options={[
            { value: "bounded_trial", label: "Run a bounded trial" },
            { value: "declined", label: "Declined" },
            { value: "no_access", label: "No access" },
          ]}
        />
        <TextField id="ud-ref" label="The decision they chose (reference)" value={udRef} onChange={setUdRef} />
        <AreaField id="ud-corrections" label="How they corrected the model (write 'none' if none)" value={udCorrections} onChange={setUdCorrections} />
        {udDecision === "bounded_trial" ? (
          <TextField id="ud-trial" label="The declared trial id" value={udTrial} onChange={setUdTrial} />
        ) : (
          <AreaField id="ud-refusal" label="Why not (a refusal with a reason is a valid result)" value={udRefusal} onChange={setUdRefusal} />
        )}
        <TextField id="ud-missing" label="The most important missing observation" value={udMissing} onChange={setUdMissing} />
        <AreaField id="ud-missing-why" label="Why it is missing" value={udMissingWhy} onChange={setUdMissingWhy} />
        <TextField id="ud-held" label="Where the supporting evidence is held" value={udHeld} onChange={setUdHeld} />
        <button
          id="ud-submit"
          type="button"
          className="button"
          disabled={
            needsRecorder || !udGate.ok || udTimeProblem !== null || !udOn || !udRef.trim() || !udCorrections.trim() || !udMissing.trim() ||
            !udMissingWhy.trim() || !udHeld.trim() ||
            (udDecision === "bounded_trial" ? !udTrial.trim() : !udRefusal.trim())
          }
          onClick={() =>
            void run(async () => {
              await api.recordUseDecision(blueprintId, {
                enrolment_id: udPerson,
                decided_on: udOn,
                ...clockFields(udClockStart, udClockEnd),
                decision: udDecision,
                decision_ref: udRef.trim(),
                model_corrections: udCorrections.trim(),
                trial_id: udDecision === "bounded_trial" ? orNull(udTrial) : null,
                refusal_reason: udDecision === "bounded_trial" ? null : orNull(udRefusal),
                missing_observation: udMissing.trim(),
                missing_observation_reason: udMissingWhy.trim(),
                evidence_held_at: udHeld.trim(),
                recorded_by: recorder,
              });
              setUdRef("");
              setUdRefusal("");
            }, "Field-use decision recorded. A refusal with its reason is kept as the result.")
          }
        >
          Record the decision
        </button>
      </Fieldset>

      <CommercialArtifactForm
        blueprintId={blueprintId}
        recorder={recorder}
        engagements={engagements}
        onRecorded={async (message) => {
          setArtifactTick((tick) => tick + 1);
          await onChange(message);
        }}
        onError={onError}
      />

      <Fieldset id="destination-proof-form" legend="Destination proof">
        <SelectField
          id="dp-person"
          label="Who speaks for it"
          value={dpPerson}
          onChange={setDpPerson}
          options={personOptions(speakers)}
          placeholder="Choose a participant"
        />
        {dpPerson && !dpGate.ok && <p className="hint" id="dp-gate">{dpGate.reason}</p>}
        <SelectField
          id="dp-destination"
          label="Destination"
          value={dpDestination}
          onChange={(value) => {
            const next = value as ProofDestination;
            setDpDestination(next);
            if (!PROOF_OUTCOMES[next].includes(dpOutcome)) setDpOutcome("declined");
          }}
          options={[
            { value: "pilot", label: "Pilot (spoken for by a buyer)" },
            { value: "product_transfer", label: "Product transfer (an operator)" },
            { value: "interview", label: "Interview (a hiring reviewer)" },
          ]}
        />
        <p className="small muted" id="dp-speaker">
          Only an eligible {PROOF_SPEAKER[dpDestination].replace("_", " ")} speaks for this destination; no record substitutes for another.
        </p>
        <SelectField
          id="dp-outcome"
          label="Outcome"
          value={dpOutcome}
          onChange={(value) => setDpOutcome(value as ProofOutcome)}
          options={outcomes.map((outcome) => ({ value: outcome, label: outcome.replace("_", " ") }))}
        />
        {support === "receipt" && (
          <SelectField
            id="dp-artifact"
            label="The buyer or reviewer's own record"
            value={dpArtifactChoice}
            onChange={setDpArtifact}
            options={pickable.map((item) => ({ value: item.id, label: item.label }))}
            placeholder={
              pickable.length ? "Choose the record" : "No matching record yet: record it in the commercial record form above"
            }
          />
        )}
        {support === "measurement" && (
          <SelectField
            id="dp-measurement"
            label="The operator's verified measurement (after the change, reproduced by an independent reviewer)"
            value={dpMeasurementChoice}
            onChange={setDpMeasurement}
            options={verifiedMeasurements.map((item) => ({
              value: item.id,
              label: `${item.role}, ${item.period_start.slice(0, 10)}, ${item.value ?? "unknown"}`,
            }))}
            placeholder={
              verifiedMeasurements.length
                ? "Choose the measurement"
                : "No verified measurement yet: record an after-the-change figure in the Trials panel and have an independent reviewer reproduce it"
            }
          />
        )}
        {support === "none" && (
          <p className="small muted" id="dp-no-record">
            A decline, no response or a missing answer carries no receipt. It is recorded as that, and the person stays counted.
          </p>
        )}
        <TextField id="dp-on" label="Observed on" type="date" value={dpOn} onChange={setDpOn} />
        <ClockFields idPrefix="dp" start={dpClockStart} end={dpClockEnd} onStart={setDpClockStart} onEnd={setDpClockEnd} problem={dpTimeProblem} />
        <AreaField id="dp-note" label="Note" value={dpNote} onChange={setDpNote} />
        <TextField id="dp-scope" label="Approved scope (needed to archive)" value={dpScope} onChange={setDpScope} />
        <TextField id="dp-basis" label="Retention basis (needed to archive)" value={dpBasis} onChange={setDpBasis} />
        <TextField id="dp-location" label="Archive location (blank to keep nothing)" value={dpLocation} onChange={setDpLocation} />
        <button
          id="dp-submit"
          type="button"
          className="button"
          disabled={
            needsRecorder || !dpGate.ok || dpTimeProblem !== null || !dpOn ||
            (support === "receipt" && !dpArtifactChoice) ||
            (support === "measurement" && !dpMeasurementChoice)
          }
          onClick={() =>
            void run(async () => {
              await api.recordDestinationProof(blueprintId, {
                enrolment_id: dpPerson,
                destination: dpDestination,
                outcome: dpOutcome,
                commercial_artifact_id: support === "receipt" ? orNull(dpArtifactChoice) : null,
                trial_measurement_id: support === "measurement" ? orNull(dpMeasurementChoice) : null,
                observed_on: dpOn,
                ...clockFields(dpClockStart, dpClockEnd),
                note: orNull(dpNote),
                approved_scope: orNull(dpScope),
                retention_basis: orNull(dpBasis),
                archive_location: orNull(dpLocation),
                recorded_by: recorder,
              });
              setDpNote("");
              setDpArtifact("");
              setDpMeasurement("");
            }, "Destination proof recorded.")
          }
        >
          Record the proof
        </button>
      </Fieldset>
    </div>
  );
}
