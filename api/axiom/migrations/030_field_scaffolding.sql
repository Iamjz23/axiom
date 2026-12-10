-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- W3d / D-24, D-47, D-70: field scaffolding. The app RECORDS the human-gated
-- sessions (decision interview, first-day study, return and transfer, field-use
-- decision, destination proof, usability session) faithfully: who, when, consent,
-- the cohort definition fixed before outcomes, and a denominator that keeps
-- everyone enrolled, including the people who refused and the people who did not
-- return. It never fabricates an outcome: a result is read from the records a
-- human made (a protocol assessment, a buyer receipt) or it is "not graded".
-- Every table is append-only; a correction is a new row that names the one it
-- supersedes. Learners reuse learning_records (migration 026); evidence reuses
-- sources, commercial_artifacts, trial_measurements and protocol_assessments.

-- ------------------------------------------------------------------- cohorts
-- A cohort is defined before any outcome is looked at, so it is immutable.
CREATE TABLE field_cohorts (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('interview', 'learning', 'field_use', 'destination', 'usability')),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  eligibility_rule TEXT NOT NULL CHECK (length(trim(eligibility_rule)) > 0),
  definition TEXT NOT NULL CHECK (length(trim(definition)) > 0),
  observation_window TEXT NOT NULL CHECK (length(trim(observation_window)) > 0),
  declared_delay_days INTEGER CHECK (declared_delay_days IS NULL OR declared_delay_days BETWEEN 1 AND 365),
  grader TEXT NOT NULL CHECK (length(trim(grader)) > 0),
  criteria TEXT NOT NULL CHECK (length(trim(criteria)) > 0),
  comparison_plan TEXT,
  counterbalanced INTEGER NOT NULL DEFAULT 0 CHECK (counterbalanced IN (0, 1)),
  declared_by TEXT NOT NULL CHECK (length(trim(declared_by)) > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  CHECK (kind <> 'learning' OR declared_delay_days IS NOT NULL),
  CHECK (counterbalanced = 0 OR length(trim(COALESCE(comparison_plan, ''))) > 0)
) STRICT;

CREATE TRIGGER field_cohorts_no_update BEFORE UPDATE ON field_cohorts
BEGIN
  SELECT RAISE(ABORT, 'a cohort definition is append-only; it was fixed before any outcome was seen');
END;

CREATE TRIGGER field_cohorts_no_delete BEFORE DELETE ON field_cohorts
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a cohort definition is append-only; it was fixed before any outcome was seen');
END;

-- --------------------------------------------------------------- enrolments
-- Every person approached is one row, whatever they answered: a refusal, an
-- ineligible person and a rehearsal participant are all in the record. Consent is
-- a fact recorded at enrolment; a later withdrawal is an event, not an edit.
CREATE TABLE field_enrolments (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  cohort_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN (
    'operator', 'lead', 'learner', 'practitioner', 'buyer', 'hiring_reviewer',
    'usability_participant', 'other')),
  participant_label TEXT NOT NULL CHECK (length(trim(participant_label)) > 0),
  participant_key TEXT NOT NULL CHECK (length(participant_key) > 0),
  participant_ref TEXT,
  consent TEXT NOT NULL CHECK (consent IN ('granted', 'declined', 'not_recorded')),
  consent_scope TEXT,
  consent_at TEXT,
  eligibility TEXT NOT NULL CHECK (eligibility IN ('eligible', 'ineligible', 'unknown')),
  eligibility_reason TEXT,
  assignment_arm TEXT CHECK (assignment_arm IS NULL OR assignment_arm IN ('current_tool_first', 'v4_first')),
  synthetic INTEGER NOT NULL DEFAULT 0 CHECK (synthetic IN (0, 1)),
  learning_id TEXT,
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  enrolled_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  UNIQUE (cohort_id, participant_key),
  FOREIGN KEY (blueprint_id, cohort_id) REFERENCES field_cohorts(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, learning_id) REFERENCES learning_records(blueprint_id, id),
  CHECK (consent <> 'granted'
    OR (length(trim(COALESCE(consent_scope, ''))) > 0 AND consent_at IS NOT NULL)),
  CHECK (eligibility = 'eligible' OR length(trim(COALESCE(eligibility_reason, ''))) > 0)
) STRICT;

CREATE INDEX field_enrolments_by_cohort ON field_enrolments(cohort_id, enrolled_at);

CREATE TRIGGER field_enrolments_role_fits_cohort BEFORE INSERT ON field_enrolments
WHEN NOT EXISTS (
  SELECT 1 FROM field_cohorts c
  WHERE c.id = NEW.cohort_id AND c.blueprint_id = NEW.blueprint_id AND (
    (c.kind = 'interview' AND NEW.role IN ('operator', 'lead', 'practitioner', 'other'))
    OR (c.kind = 'learning' AND NEW.role IN ('learner', 'practitioner', 'other'))
    OR (c.kind = 'field_use' AND NEW.role IN ('operator', 'lead', 'other'))
    OR (c.kind = 'destination' AND NEW.role IN ('buyer', 'operator', 'hiring_reviewer', 'other'))
    OR (c.kind = 'usability' AND NEW.role IN ('usability_participant', 'hiring_reviewer', 'buyer', 'other'))))
BEGIN
  SELECT RAISE(ABORT, 'that role does not belong in this kind of cohort');
END;

CREATE TRIGGER field_enrolments_no_update BEFORE UPDATE ON field_enrolments
BEGIN
  SELECT RAISE(ABORT, 'an enrolment is append-only; record an event or a correction that supersedes it');
END;

CREATE TRIGGER field_enrolments_no_delete BEFORE DELETE ON field_enrolments
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'an enrolment is append-only; record an event or a correction that supersedes it');
END;

-- What happened to an enrolled person afterwards. A person who withdrew, did not
-- come, or did not return stays counted; the event says why the count did not
-- advance.
CREATE TABLE field_enrolment_events (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  enrolment_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('withdrew', 'no_show', 'did_not_return', 'unreachable')),
  note TEXT NOT NULL CHECK (length(trim(note)) > 0),
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (enrolment_id, kind),
  FOREIGN KEY (blueprint_id, enrolment_id) REFERENCES field_enrolments(blueprint_id, id) ON DELETE CASCADE
) STRICT;

CREATE TRIGGER field_enrolment_events_no_update BEFORE UPDATE ON field_enrolment_events
BEGIN
  SELECT RAISE(ABORT, 'an enrolment event is append-only');
END;

CREATE TRIGGER field_enrolment_events_no_delete BEFORE DELETE ON field_enrolment_events
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'an enrolment event is append-only');
END;

-- ------------------------------------------------- M2.1 / M2.4 decision interview
CREATE TABLE field_interviews (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  enrolment_id TEXT NOT NULL,
  interviewed_at TEXT NOT NULL CHECK (length(interviewed_at) >= 10),
  period_start TEXT NOT NULL CHECK (length(period_start) >= 10),
  period_end TEXT NOT NULL CHECK (length(period_end) >= 10 AND period_end >= period_start),
  costly_time TEXT NOT NULL CHECK (length(trim(costly_time)) > 0),
  stop_errors TEXT NOT NULL CHECK (length(trim(stop_errors)) > 0),
  friction_statement TEXT,
  friction_permitted_by TEXT,
  supersedes_id TEXT,
  correction_reason TEXT,
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, enrolment_id) REFERENCES field_enrolments(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, supersedes_id) REFERENCES field_interviews(blueprint_id, id),
  CHECK (friction_statement IS NULL
    OR (length(trim(friction_statement)) > 0 AND length(trim(COALESCE(friction_permitted_by, ''))) > 0)),
  CHECK ((supersedes_id IS NULL) = (correction_reason IS NULL)),
  CHECK (supersedes_id IS NULL OR supersedes_id <> id)
) STRICT;

CREATE UNIQUE INDEX field_interviews_one_successor
  ON field_interviews(supersedes_id) WHERE supersedes_id IS NOT NULL;

CREATE TRIGGER field_interviews_consent BEFORE INSERT ON field_interviews
WHEN NOT EXISTS (
  SELECT 1 FROM field_enrolments e
  WHERE e.id = NEW.enrolment_id AND e.blueprint_id = NEW.blueprint_id AND e.consent = 'granted')
BEGIN
  SELECT RAISE(ABORT, 'consent is required: a session is recorded only for a participant who consented');
END;

CREATE TRIGGER field_interviews_supersede BEFORE INSERT ON field_interviews
WHEN (NEW.supersedes_id IS NULL AND EXISTS (
    SELECT 1 FROM field_interviews p WHERE p.enrolment_id = NEW.enrolment_id))
  OR (NEW.supersedes_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM field_interviews p
    WHERE p.id = NEW.supersedes_id AND p.enrolment_id = NEW.enrolment_id))
BEGIN
  SELECT RAISE(ABORT, 'a later interview of the same person supersedes the earlier one');
END;

CREATE TRIGGER field_interviews_no_update BEFORE UPDATE ON field_interviews
BEGIN
  SELECT RAISE(ABORT, 'an interview record is append-only; record a correction that supersedes it');
END;

CREATE TRIGGER field_interviews_no_delete BEFORE DELETE ON field_interviews
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'an interview record is append-only; record a correction that supersedes it');
END;

-- One row per case the interviewee walked through. An observed case carries the
-- artifact, the owner and the terminal disposition, so a reviewer can walk from
-- the case to all three; "we usually do X" is a reported practice and stays one.
CREATE TABLE field_interview_cases (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  interview_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('last_ordinary_release', 'last_hold', 'contrary_example')),
  basis TEXT NOT NULL CHECK (basis IN ('observed_case', 'reported_practice')),
  case_ref TEXT NOT NULL CHECK (length(trim(case_ref)) > 0),
  practice_statement TEXT,
  artifact_source_id TEXT,
  artifact_source_version INTEGER,
  artifact_label TEXT,
  artifact_date TEXT,
  artifact_location TEXT,
  artifact_shareable INTEGER CHECK (artifact_shareable IS NULL OR artifact_shareable IN (0, 1)),
  decision_owner TEXT,
  override_owner TEXT,
  terminal_disposition TEXT,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, interview_id) REFERENCES field_interviews(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, artifact_source_id) REFERENCES sources(blueprint_id, id),
  CHECK (basis <> 'observed_case' OR (
    length(trim(COALESCE(decision_owner, ''))) > 0
    AND length(trim(COALESCE(terminal_disposition, ''))) > 0
    AND length(trim(COALESCE(artifact_date, ''))) >= 10
    AND artifact_shareable IS NOT NULL
    AND (artifact_source_id IS NOT NULL OR length(trim(COALESCE(artifact_label, ''))) > 0))),
  CHECK (basis <> 'reported_practice' OR (
    length(trim(COALESCE(practice_statement, ''))) > 0 AND terminal_disposition IS NULL)),
  CHECK (kind <> 'last_hold' OR length(trim(COALESCE(override_owner, ''))) > 0),
  CHECK ((artifact_source_id IS NULL) = (artifact_source_version IS NULL))
) STRICT;

CREATE INDEX field_interview_cases_by_interview ON field_interview_cases(interview_id);

CREATE TRIGGER field_interview_cases_no_update BEFORE UPDATE ON field_interview_cases
BEGIN
  SELECT RAISE(ABORT, 'an interview case is append-only');
END;

CREATE TRIGGER field_interview_cases_no_delete BEFORE DELETE ON field_interview_cases
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'an interview case is append-only');
END;

-- M2.4: two accounts of the same exception, from two different people. A source
-- version is pinned, so replacing the source later cannot silently replace what
-- this person said.
CREATE TABLE field_interview_accounts (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  interview_id TEXT NOT NULL,
  enrolment_id TEXT NOT NULL,
  exception_ref TEXT NOT NULL CHECK (length(trim(exception_ref)) > 0),
  account_role TEXT NOT NULL CHECK (account_role IN ('worker', 'acceptor')),
  account TEXT NOT NULL CHECK (length(trim(account)) > 0),
  evidence_source_id TEXT,
  evidence_source_version INTEGER,
  evidence_date TEXT NOT NULL CHECK (length(evidence_date) >= 10),
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  UNIQUE (interview_id, exception_ref, account_role),
  FOREIGN KEY (blueprint_id, interview_id) REFERENCES field_interviews(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, enrolment_id) REFERENCES field_enrolments(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, evidence_source_id) REFERENCES sources(blueprint_id, id),
  CHECK ((evidence_source_id IS NULL) = (evidence_source_version IS NULL))
) STRICT;

CREATE TRIGGER field_interview_accounts_consent BEFORE INSERT ON field_interview_accounts
WHEN NOT EXISTS (
  SELECT 1 FROM field_enrolments e
  WHERE e.id = NEW.enrolment_id AND e.blueprint_id = NEW.blueprint_id AND e.consent = 'granted')
BEGIN
  SELECT RAISE(ABORT, 'consent is required: a session is recorded only for a participant who consented');
END;

CREATE TRIGGER field_interview_accounts_no_update BEFORE UPDATE ON field_interview_accounts
BEGIN
  SELECT RAISE(ABORT, 'an account is append-only');
END;

CREATE TRIGGER field_interview_accounts_no_delete BEFORE DELETE ON field_interview_accounts
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'an account is append-only');
END;

-- A disagreement ties the two accounts to the fields they differ on, an evidence
-- date and the next observation, and states what stays unknown and for which
-- scope. It carries no verification state: nothing here can advance one.
CREATE TABLE field_account_disagreements (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  worker_account_id TEXT NOT NULL,
  acceptor_account_id TEXT NOT NULL,
  fields_json TEXT NOT NULL CHECK (
    json_valid(fields_json) AND json_type(fields_json) = 'array' AND json_array_length(fields_json) >= 1),
  evidence_date TEXT NOT NULL CHECK (length(evidence_date) >= 10),
  next_observation TEXT NOT NULL CHECK (length(trim(next_observation)) > 0),
  scoped_unknown TEXT NOT NULL CHECK (length(trim(scoped_unknown)) > 0),
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  UNIQUE (worker_account_id, acceptor_account_id),
  FOREIGN KEY (blueprint_id, worker_account_id) REFERENCES field_interview_accounts(blueprint_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, acceptor_account_id) REFERENCES field_interview_accounts(blueprint_id, id)
    ON DELETE CASCADE
) STRICT;

CREATE TRIGGER field_account_disagreements_pair BEFORE INSERT ON field_account_disagreements
WHEN NOT EXISTS (
  SELECT 1 FROM field_interview_accounts w, field_interview_accounts a
  WHERE w.id = NEW.worker_account_id AND a.id = NEW.acceptor_account_id
    AND w.account_role = 'worker' AND a.account_role = 'acceptor'
    AND w.exception_ref = a.exception_ref AND w.enrolment_id <> a.enrolment_id)
BEGIN
  SELECT RAISE(ABORT, 'a disagreement pairs a worker account with an acceptor account of the same exception from two different people');
END;

CREATE TRIGGER field_account_disagreements_no_update BEFORE UPDATE ON field_account_disagreements
BEGIN
  SELECT RAISE(ABORT, 'a disagreement is append-only');
END;

CREATE TRIGGER field_account_disagreements_no_delete BEFORE DELETE ON field_account_disagreements
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a disagreement is append-only');
END;

-- ------------------------------------------------------ M7.2 first-day study
-- One learner, one case, one day. The score is read from the linked protocol
-- assessment (a human marked each rubric element); this row never stores a pass.
CREATE TABLE field_first_day (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  enrolment_id TEXT NOT NULL,
  case_key TEXT NOT NULL CHECK (length(trim(case_key)) > 0),
  started_at TEXT NOT NULL CHECK (length(started_at) >= 10),
  whole_session_minutes INTEGER CHECK (whole_session_minutes IS NULL OR whole_session_minutes BETWEEN 0 AND 100000),
  explanation_minutes INTEGER CHECK (explanation_minutes IS NULL OR explanation_minutes BETWEEN 0 AND 100000),
  pretest_assessment_id TEXT,
  protocol_assessment_id TEXT,
  frozen_run_id TEXT,
  practitioner_exception INTEGER NOT NULL CHECK (practitioner_exception IN (0, 1)),
  help_used_json TEXT NOT NULL CHECK (json_valid(help_used_json) AND json_type(help_used_json) = 'array'),
  omissions TEXT NOT NULL CHECK (length(trim(omissions)) > 0),
  declared_delay_days INTEGER NOT NULL CHECK (declared_delay_days BETWEEN 1 AND 365),
  return_due_on TEXT NOT NULL CHECK (length(return_due_on) = 10),
  supersedes_id TEXT,
  correction_reason TEXT,
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, enrolment_id) REFERENCES field_enrolments(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, pretest_assessment_id) REFERENCES assessments(blueprint_id, id),
  FOREIGN KEY (blueprint_id, protocol_assessment_id) REFERENCES protocol_assessments(blueprint_id, id),
  FOREIGN KEY (blueprint_id, frozen_run_id) REFERENCES decision_runs(blueprint_id, id),
  FOREIGN KEY (blueprint_id, supersedes_id) REFERENCES field_first_day(blueprint_id, id),
  CHECK ((supersedes_id IS NULL) = (correction_reason IS NULL)),
  CHECK (supersedes_id IS NULL OR supersedes_id <> id)
) STRICT;

CREATE UNIQUE INDEX field_first_day_one_successor
  ON field_first_day(supersedes_id) WHERE supersedes_id IS NOT NULL;

CREATE TRIGGER field_first_day_consent BEFORE INSERT ON field_first_day
WHEN NOT EXISTS (
  SELECT 1 FROM field_enrolments e
  WHERE e.id = NEW.enrolment_id AND e.blueprint_id = NEW.blueprint_id AND e.consent = 'granted')
BEGIN
  SELECT RAISE(ABORT, 'consent is required: a session is recorded only for a participant who consented');
END;

CREATE TRIGGER field_first_day_links BEFORE INSERT ON field_first_day
WHEN (NEW.supersedes_id IS NULL AND EXISTS (
    SELECT 1 FROM field_first_day p WHERE p.enrolment_id = NEW.enrolment_id AND p.case_key = NEW.case_key))
  OR (NEW.supersedes_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM field_first_day p
    WHERE p.id = NEW.supersedes_id AND p.enrolment_id = NEW.enrolment_id AND p.case_key = NEW.case_key))
  OR (NEW.protocol_assessment_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM protocol_assessments a
    WHERE a.id = NEW.protocol_assessment_id AND a.case_key = NEW.case_key))
  OR (NEW.pretest_assessment_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM assessments a WHERE a.id = NEW.pretest_assessment_id AND a.case_key = NEW.case_key))
BEGIN
  SELECT RAISE(ABORT, 'a first-day record supersedes its own earlier record and links assessments of its own case');
END;

CREATE TRIGGER field_first_day_no_update BEFORE UPDATE ON field_first_day
BEGIN
  SELECT RAISE(ABORT, 'a first-day record is append-only; record a correction that supersedes it');
END;

CREATE TRIGGER field_first_day_no_delete BEFORE DELETE ON field_first_day
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a first-day record is append-only; record a correction that supersedes it');
END;

-- ----------------------------------------------------- M7.3 return and transfer
-- A return attempt on a different case. It is graded separately from the first
-- day, and only a blind attempt (no key shown, no hint) counts as transfer.
CREATE TABLE field_transfer_attempts (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  enrolment_id TEXT NOT NULL,
  first_day_id TEXT NOT NULL,
  transfer_case_key TEXT NOT NULL CHECK (length(trim(transfer_case_key)) > 0),
  attempted_at TEXT NOT NULL CHECK (length(attempted_at) >= 10),
  key_shown INTEGER NOT NULL CHECK (key_shown IN (0, 1)),
  hints_used TEXT,
  changed_surface TEXT NOT NULL CHECK (length(trim(changed_surface)) > 0),
  changed_resource TEXT NOT NULL CHECK (length(trim(changed_resource)) > 0),
  changed_authority TEXT NOT NULL CHECK (length(trim(changed_authority)) > 0),
  latency_minutes INTEGER NOT NULL CHECK (latency_minutes BETWEEN 0 AND 100000),
  reasoning TEXT NOT NULL CHECK (length(trim(reasoning)) > 0),
  justified_hold TEXT NOT NULL CHECK (justified_hold IN ('yes', 'no', 'not_applicable')),
  protocol_assessment_id TEXT,
  supersedes_id TEXT,
  correction_reason TEXT,
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, enrolment_id) REFERENCES field_enrolments(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, first_day_id) REFERENCES field_first_day(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, protocol_assessment_id) REFERENCES protocol_assessments(blueprint_id, id),
  FOREIGN KEY (blueprint_id, supersedes_id) REFERENCES field_transfer_attempts(blueprint_id, id),
  CHECK ((supersedes_id IS NULL) = (correction_reason IS NULL)),
  CHECK (supersedes_id IS NULL OR supersedes_id <> id)
) STRICT;

CREATE UNIQUE INDEX field_transfer_attempts_one_successor
  ON field_transfer_attempts(supersedes_id) WHERE supersedes_id IS NOT NULL;

CREATE TRIGGER field_transfer_attempts_consent BEFORE INSERT ON field_transfer_attempts
WHEN NOT EXISTS (
  SELECT 1 FROM field_enrolments e
  WHERE e.id = NEW.enrolment_id AND e.blueprint_id = NEW.blueprint_id AND e.consent = 'granted')
BEGIN
  SELECT RAISE(ABORT, 'consent is required: a session is recorded only for a participant who consented');
END;

CREATE TRIGGER field_transfer_attempts_links BEFORE INSERT ON field_transfer_attempts
WHEN NOT EXISTS (
    SELECT 1 FROM field_first_day f
    WHERE f.id = NEW.first_day_id AND f.enrolment_id = NEW.enrolment_id
      AND f.case_key <> NEW.transfer_case_key)
  OR (NEW.supersedes_id IS NULL AND EXISTS (
    SELECT 1 FROM field_transfer_attempts p
    WHERE p.first_day_id = NEW.first_day_id AND p.transfer_case_key = NEW.transfer_case_key))
  OR (NEW.supersedes_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM field_transfer_attempts p
    WHERE p.id = NEW.supersedes_id AND p.first_day_id = NEW.first_day_id
      AND p.transfer_case_key = NEW.transfer_case_key))
  OR (NEW.protocol_assessment_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM protocol_assessments a
    WHERE a.id = NEW.protocol_assessment_id AND a.case_key = NEW.transfer_case_key
      AND a.id <> COALESCE(
        (SELECT f.protocol_assessment_id FROM field_first_day f WHERE f.id = NEW.first_day_id), '')))
BEGIN
  SELECT RAISE(ABORT, 'a transfer attempt is on a different case from the first day, is graded by its own assessment, and supersedes only its own earlier attempt');
END;

CREATE TRIGGER field_transfer_attempts_no_update BEFORE UPDATE ON field_transfer_attempts
BEGIN
  SELECT RAISE(ABORT, 'a transfer attempt is append-only; record a correction that supersedes it');
END;

CREATE TRIGGER field_transfer_attempts_no_delete BEFORE DELETE ON field_transfer_attempts
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a transfer attempt is append-only; record a correction that supersedes it');
END;

-- What changed after a transfer that did not pass (hint, retry, teaching, a
-- change to the model). Appended; never edited.
CREATE TABLE field_transfer_changes (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  transfer_id TEXT NOT NULL,
  change_kind TEXT NOT NULL CHECK (change_kind IN ('hint', 'retry', 'teaching', 'model_change', 'none')),
  what_changed TEXT NOT NULL CHECK (length(trim(what_changed)) > 0),
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, transfer_id) REFERENCES field_transfer_attempts(blueprint_id, id) ON DELETE CASCADE
) STRICT;

CREATE TRIGGER field_transfer_changes_no_update BEFORE UPDATE ON field_transfer_changes
BEGIN
  SELECT RAISE(ABORT, 'a record of what changed is append-only');
END;

CREATE TRIGGER field_transfer_changes_no_delete BEFORE DELETE ON field_transfer_changes
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a record of what changed is append-only');
END;

-- ------------------------------------------------- M8.1 field-use qualification
-- One dated operator decision: a bounded trial, a refusal or no access. A
-- decision that points at a synthetic or replay trial is recorded, but the read
-- says it cannot close the ticket.
CREATE TABLE field_use_decisions (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  enrolment_id TEXT NOT NULL,
  decided_on TEXT NOT NULL CHECK (length(decided_on) >= 10),
  decision TEXT NOT NULL CHECK (decision IN ('bounded_trial', 'declined', 'no_access')),
  decision_ref TEXT NOT NULL CHECK (length(trim(decision_ref)) > 0),
  model_corrections TEXT NOT NULL CHECK (length(trim(model_corrections)) > 0),
  trial_id TEXT,
  refusal_reason TEXT,
  missing_observation TEXT NOT NULL CHECK (length(trim(missing_observation)) > 0),
  missing_observation_reason TEXT NOT NULL CHECK (length(trim(missing_observation_reason)) > 0),
  evidence_held_at TEXT NOT NULL CHECK (length(trim(evidence_held_at)) > 0),
  supersedes_id TEXT,
  correction_reason TEXT,
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, enrolment_id) REFERENCES field_enrolments(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, trial_id) REFERENCES trials(blueprint_id, id),
  FOREIGN KEY (blueprint_id, supersedes_id) REFERENCES field_use_decisions(blueprint_id, id),
  CHECK ((decision = 'bounded_trial') = (trial_id IS NOT NULL)),
  CHECK (decision = 'bounded_trial' OR length(trim(COALESCE(refusal_reason, ''))) > 0),
  CHECK ((supersedes_id IS NULL) = (correction_reason IS NULL)),
  CHECK (supersedes_id IS NULL OR supersedes_id <> id)
) STRICT;

CREATE UNIQUE INDEX field_use_decisions_one_successor
  ON field_use_decisions(supersedes_id) WHERE supersedes_id IS NOT NULL;

CREATE TRIGGER field_use_decisions_consent BEFORE INSERT ON field_use_decisions
WHEN NOT EXISTS (
  SELECT 1 FROM field_enrolments e
  WHERE e.id = NEW.enrolment_id AND e.blueprint_id = NEW.blueprint_id AND e.consent = 'granted')
BEGIN
  SELECT RAISE(ABORT, 'consent is required: a session is recorded only for a participant who consented');
END;

CREATE TRIGGER field_use_decisions_supersede BEFORE INSERT ON field_use_decisions
WHEN (NEW.supersedes_id IS NULL AND EXISTS (
    SELECT 1 FROM field_use_decisions p
    WHERE p.enrolment_id = NEW.enrolment_id AND p.decision_ref = NEW.decision_ref))
  OR (NEW.supersedes_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM field_use_decisions p
    WHERE p.id = NEW.supersedes_id AND p.enrolment_id = NEW.enrolment_id))
BEGIN
  SELECT RAISE(ABORT, 'a later decision on the same question supersedes the earlier one');
END;

CREATE TRIGGER field_use_decisions_no_update BEFORE UPDATE ON field_use_decisions
BEGIN
  SELECT RAISE(ABORT, 'a field-use decision is append-only; record a correction that supersedes it');
END;

CREATE TRIGGER field_use_decisions_no_delete BEFORE DELETE ON field_use_decisions
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a field-use decision is append-only; record a correction that supersedes it');
END;

-- ----------------------------------------------- M8.2 destination-specific proof
-- No record substitutes for another: cash needs a buyer receipt from a buyer, a
-- process result an operator measurement from an operator, an assessment the
-- hiring reviewer's own feedback. The amount is read from the linked record, never
-- typed here.
CREATE TABLE field_destination_proofs (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  enrolment_id TEXT NOT NULL,
  destination TEXT NOT NULL CHECK (destination IN ('pilot', 'product_transfer', 'interview')),
  outcome TEXT NOT NULL CHECK (outcome IN (
    'paid', 'declined', 'refunded', 'no_response', 'missing', 'measured', 'assessed')),
  support_kind TEXT CHECK (support_kind IS NULL OR support_kind IN (
    'buyer_receipt', 'operator_measurement', 'hiring_review')),
  commercial_artifact_id TEXT,
  trial_measurement_id TEXT,
  observed_on TEXT NOT NULL CHECK (length(observed_on) >= 10),
  note TEXT,
  approved_scope TEXT,
  retention_basis TEXT,
  archive_location TEXT,
  supersedes_id TEXT,
  correction_reason TEXT,
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, enrolment_id) REFERENCES field_enrolments(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, commercial_artifact_id) REFERENCES commercial_artifacts(blueprint_id, id),
  FOREIGN KEY (blueprint_id, trial_measurement_id) REFERENCES trial_measurements(blueprint_id, id),
  FOREIGN KEY (blueprint_id, supersedes_id) REFERENCES field_destination_proofs(blueprint_id, id),
  CHECK ((destination = 'pilot' AND outcome IN ('paid', 'declined', 'refunded', 'no_response', 'missing'))
    OR (destination = 'product_transfer' AND outcome IN ('measured', 'declined', 'no_response', 'missing'))
    OR (destination = 'interview' AND outcome IN ('assessed', 'declined', 'no_response', 'missing'))),
  CHECK (support_kind IS (CASE
    WHEN outcome IN ('paid', 'refunded') THEN 'buyer_receipt'
    WHEN outcome = 'measured' THEN 'operator_measurement'
    WHEN outcome = 'assessed' THEN 'hiring_review' END)),
  CHECK ((outcome IN ('paid', 'refunded', 'assessed')) = (commercial_artifact_id IS NOT NULL)),
  CHECK ((outcome = 'measured') = (trial_measurement_id IS NOT NULL)),
  CHECK (archive_location IS NULL OR (
    length(trim(COALESCE(approved_scope, ''))) > 0 AND length(trim(COALESCE(retention_basis, ''))) > 0)),
  CHECK ((supersedes_id IS NULL) = (correction_reason IS NULL)),
  CHECK (supersedes_id IS NULL OR supersedes_id <> id)
) STRICT;

CREATE UNIQUE INDEX field_destination_proofs_one_successor
  ON field_destination_proofs(supersedes_id) WHERE supersedes_id IS NOT NULL;

CREATE TRIGGER field_destination_proofs_consent BEFORE INSERT ON field_destination_proofs
WHEN NOT EXISTS (
  SELECT 1 FROM field_enrolments e
  WHERE e.id = NEW.enrolment_id AND e.blueprint_id = NEW.blueprint_id AND e.consent = 'granted')
BEGIN
  SELECT RAISE(ABORT, 'consent is required: a session is recorded only for a participant who consented');
END;

-- The role that speaks for each destination, and the kind of record that backs it.
CREATE TRIGGER field_destination_proofs_support BEFORE INSERT ON field_destination_proofs
WHEN NOT EXISTS (
    SELECT 1 FROM field_enrolments e
    WHERE e.id = NEW.enrolment_id AND (
      (NEW.destination = 'pilot' AND e.role = 'buyer')
      OR (NEW.destination = 'product_transfer' AND e.role = 'operator')
      OR (NEW.destination = 'interview' AND e.role = 'hiring_reviewer')))
  OR (NEW.outcome IN ('paid', 'refunded') AND NOT EXISTS (
    SELECT 1 FROM commercial_artifacts a, field_enrolments e
    WHERE a.id = NEW.commercial_artifact_id AND e.id = NEW.enrolment_id
      AND a.track = 'buyer' AND a.synthetic = e.synthetic
      AND a.kind = CASE NEW.outcome WHEN 'paid' THEN 'cash_receipt' ELSE 'refund' END))
  OR (NEW.outcome = 'assessed' AND NOT EXISTS (
    SELECT 1 FROM commercial_artifacts a, field_enrolments e
    WHERE a.id = NEW.commercial_artifact_id AND e.id = NEW.enrolment_id
      AND a.track = 'career' AND a.synthetic = e.synthetic AND a.kind = 'interview_feedback'))
  OR (NEW.outcome = 'measured' AND NOT EXISTS (
    SELECT 1 FROM trial_measurements m
    WHERE m.id = NEW.trial_measurement_id AND m.status = 'observed'))
  OR (NEW.supersedes_id IS NULL AND EXISTS (
    SELECT 1 FROM field_destination_proofs p
    WHERE p.enrolment_id = NEW.enrolment_id AND p.destination = NEW.destination))
  OR (NEW.supersedes_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM field_destination_proofs p
    WHERE p.id = NEW.supersedes_id AND p.enrolment_id = NEW.enrolment_id
      AND p.destination = NEW.destination))
BEGIN
  SELECT RAISE(ABORT, 'a destination proof is backed by its own kind of record from the right role: no record substitutes for another');
END;

CREATE TRIGGER field_destination_proofs_no_update BEFORE UPDATE ON field_destination_proofs
BEGIN
  SELECT RAISE(ABORT, 'a destination proof is append-only; record a correction that supersedes it');
END;

CREATE TRIGGER field_destination_proofs_no_delete BEFORE DELETE ON field_destination_proofs
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a destination proof is append-only; record a correction that supersedes it');
END;

-- -------------------------------------------------------- UX-11 usability session
-- A person who did not build the app starts unaided from the landing screen. The
-- facilitator logs each task as completed, assisted or abandoned, and the
-- participant's own words. The session outcome is what the facilitator logged;
-- it cannot claim more than the task rows show.
CREATE TABLE field_usability_sessions (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  enrolment_id TEXT NOT NULL,
  participant_role TEXT NOT NULL CHECK (participant_role IN (
    'domain_operator', 'unfamiliar_learner', 'buying_reviewer', 'hiring_reviewer')),
  facilitator TEXT NOT NULL CHECK (length(trim(facilitator)) > 0),
  prior_familiarity TEXT NOT NULL CHECK (length(trim(prior_familiarity)) > 0),
  device TEXT NOT NULL CHECK (length(trim(device)) > 0),
  accommodations TEXT NOT NULL CHECK (length(trim(accommodations)) > 0),
  app_version TEXT NOT NULL CHECK (length(trim(app_version)) > 0),
  data_basis TEXT NOT NULL CHECK (data_basis IN ('seeded', 'field')),
  started_at TEXT NOT NULL CHECK (length(started_at) >= 10),
  ended_at TEXT CHECK (ended_at IS NULL OR (length(ended_at) >= 10 AND ended_at >= started_at)),
  active_minutes INTEGER CHECK (active_minutes IS NULL OR active_minutes BETWEEN 0 AND 100000),
  started_unaided INTEGER NOT NULL CHECK (started_unaided IN (0, 1)),
  outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'assisted', 'abandoned')),
  supersedes_id TEXT,
  correction_reason TEXT,
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, enrolment_id) REFERENCES field_enrolments(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, supersedes_id) REFERENCES field_usability_sessions(blueprint_id, id),
  CHECK ((supersedes_id IS NULL) = (correction_reason IS NULL)),
  CHECK (supersedes_id IS NULL OR supersedes_id <> id)
) STRICT;

CREATE UNIQUE INDEX field_usability_sessions_one_successor
  ON field_usability_sessions(supersedes_id) WHERE supersedes_id IS NOT NULL;

CREATE TRIGGER field_usability_sessions_consent BEFORE INSERT ON field_usability_sessions
WHEN NOT EXISTS (
  SELECT 1 FROM field_enrolments e
  WHERE e.id = NEW.enrolment_id AND e.blueprint_id = NEW.blueprint_id AND e.consent = 'granted')
BEGIN
  SELECT RAISE(ABORT, 'consent is required: a session is recorded only for a participant who consented');
END;

CREATE TRIGGER field_usability_sessions_supersede BEFORE INSERT ON field_usability_sessions
WHEN (NEW.supersedes_id IS NULL AND EXISTS (
    SELECT 1 FROM field_usability_sessions p WHERE p.enrolment_id = NEW.enrolment_id))
  OR (NEW.supersedes_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM field_usability_sessions p
    WHERE p.id = NEW.supersedes_id AND p.enrolment_id = NEW.enrolment_id))
BEGIN
  SELECT RAISE(ABORT, 'a later usability session of the same person supersedes the earlier one');
END;

CREATE TRIGGER field_usability_sessions_no_update BEFORE UPDATE ON field_usability_sessions
BEGIN
  SELECT RAISE(ABORT, 'a usability session is append-only; record a correction that supersedes it');
END;

CREATE TRIGGER field_usability_sessions_no_delete BEFORE DELETE ON field_usability_sessions
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a usability session is append-only; record a correction that supersedes it');
END;

CREATE TABLE field_usability_tasks (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  task_key TEXT NOT NULL CHECK (task_key IN (
    'find_bottleneck', 'identify_private_claim', 'fork_and_stress', 'explain_hold', 'produce_artifact')),
  result TEXT NOT NULL CHECK (result IN ('completed', 'assisted', 'abandoned', 'not_attempted')),
  started_at TEXT,
  ended_at TEXT,
  interventions INTEGER NOT NULL DEFAULT 0 CHECK (interventions BETWEEN 0 AND 1000),
  intervention_note TEXT,
  first_wrong_turn TEXT,
  errors TEXT,
  participant_words TEXT,
  UNIQUE (blueprint_id, id),
  UNIQUE (session_id, task_key),
  FOREIGN KEY (blueprint_id, session_id) REFERENCES field_usability_sessions(blueprint_id, id) ON DELETE CASCADE,
  CHECK (result <> 'assisted' OR (interventions >= 1 AND length(trim(COALESCE(intervention_note, ''))) > 0)),
  CHECK (result <> 'completed' OR interventions = 0)
) STRICT;

CREATE TRIGGER field_usability_tasks_no_update BEFORE UPDATE ON field_usability_tasks
BEGIN
  SELECT RAISE(ABORT, 'a usability task is append-only');
END;

CREATE TRIGGER field_usability_tasks_no_delete BEFORE DELETE ON field_usability_tasks
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a usability task is append-only');
END;

-- A reviewer inspects the artifact the participant produced, blind to how it was
-- made where that is feasible, and answers the two closing questions.
CREATE TABLE field_usability_reviews (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  enrolment_id TEXT NOT NULL,
  blind_to_method INTEGER NOT NULL CHECK (blind_to_method IN (0, 1)),
  decision_would_make TEXT NOT NULL CHECK (length(trim(decision_would_make)) > 0),
  fact_to_verify_first TEXT NOT NULL CHECK (length(trim(fact_to_verify_first)) > 0),
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  UNIQUE (session_id, enrolment_id),
  FOREIGN KEY (blueprint_id, session_id) REFERENCES field_usability_sessions(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, enrolment_id) REFERENCES field_enrolments(blueprint_id, id) ON DELETE CASCADE
) STRICT;

CREATE TRIGGER field_usability_reviews_consent BEFORE INSERT ON field_usability_reviews
WHEN NOT EXISTS (
  SELECT 1 FROM field_enrolments e
  WHERE e.id = NEW.enrolment_id AND e.blueprint_id = NEW.blueprint_id AND e.consent = 'granted')
BEGIN
  SELECT RAISE(ABORT, 'consent is required: a session is recorded only for a participant who consented');
END;

CREATE TRIGGER field_usability_reviews_other_person BEFORE INSERT ON field_usability_reviews
WHEN EXISTS (
  SELECT 1 FROM field_usability_sessions s WHERE s.id = NEW.session_id AND s.enrolment_id = NEW.enrolment_id)
BEGIN
  SELECT RAISE(ABORT, 'the reviewer of an artifact is not the participant who made it');
END;

CREATE TRIGGER field_usability_reviews_no_update BEFORE UPDATE ON field_usability_reviews
BEGIN
  SELECT RAISE(ABORT, 'a usability review is append-only');
END;

CREATE TRIGGER field_usability_reviews_no_delete BEFORE DELETE ON field_usability_reviews
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a usability review is append-only');
END;
