-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- W3a / PROOF-1: measurement definitions (immutable versions), typed trial
-- measurements, review events (accepted, rejected or inconclusive), commercial
-- and career artifacts as an append-only chain with a fixed state machine,
-- learning-evidence states, appended assessment versions and assessor decisions,
-- and the UX-09 appended protocol assessments. Every child row names its
-- blueprint and a composite foreign key proves the parent has the same one.

-- Parent keys the composite foreign keys below point at.
CREATE UNIQUE INDEX trials_by_blueprint_id ON trials(blueprint_id, id);
CREATE UNIQUE INDEX decision_runs_by_blueprint_id ON decision_runs(blueprint_id, id);
CREATE UNIQUE INDEX assessments_by_blueprint_id ON assessments(blueprint_id, id);
CREATE UNIQUE INDEX protocol_sessions_by_blueprint_id ON protocol_sessions(blueprint_id, id);

-- The allowed moves of each evidence state machine ('' is the start). The rows
-- are fixed: a trigger refuses any change, so a state cannot be reached by
-- editing the table that says which states may follow.
CREATE TABLE state_transitions (
  machine TEXT NOT NULL CHECK (machine IN ('buyer', 'career', 'learning')),
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  PRIMARY KEY (machine, from_state, to_state)
) STRICT;

INSERT INTO state_transitions(machine, from_state, to_state) VALUES
  ('buyer', '', 'customer_problem'),
  ('buyer', 'customer_problem', 'budget_owner_interview'),
  ('buyer', 'customer_problem', 'sample_shared'),
  ('buyer', 'budget_owner_interview', 'sample_shared'),
  ('buyer', 'sample_shared', 'scoped_offer'),
  ('buyer', 'scoped_offer', 'signed_order'),
  ('buyer', 'scoped_offer', 'declined'),
  ('buyer', 'scoped_offer', 'no_response'),
  ('buyer', 'no_response', 'signed_order'),
  ('buyer', 'no_response', 'declined'),
  ('buyer', 'signed_order', 'invoice'),
  ('buyer', 'invoice', 'cash_receipt'),
  ('buyer', 'cash_receipt', 'cash_receipt'),
  ('buyer', 'cash_receipt', 'refund'),
  ('buyer', 'refund', 'refund'),
  ('career', '', 'submission'),
  ('career', '', 'sample_reviewed'),
  ('career', 'submission', 'sample_reviewed'),
  ('career', 'submission', 'no_response'),
  ('career', 'submission', 'declined'),
  ('career', 'sample_reviewed', 'interview_feedback'),
  ('career', 'sample_reviewed', 'invitation'),
  ('career', 'sample_reviewed', 'no_response'),
  ('career', 'sample_reviewed', 'declined'),
  ('career', 'interview_feedback', 'invitation'),
  ('career', 'interview_feedback', 'no_response'),
  ('career', 'interview_feedback', 'declined'),
  ('career', 'invitation', 'offer'),
  ('career', 'invitation', 'no_response'),
  ('career', 'invitation', 'declined'),
  ('career', 'offer', 'acceptance'),
  ('career', 'offer', 'no_response'),
  ('career', 'offer', 'declined'),
  ('learning', '', 'invited'),
  ('learning', 'invited', 'started'),
  ('learning', 'invited', 'declined'),
  ('learning', 'invited', 'missing'),
  ('learning', 'started', 'attempted'),
  ('learning', 'started', 'declined'),
  ('learning', 'started', 'missing'),
  ('learning', 'attempted', 'independently_scored'),
  ('learning', 'attempted', 'declined'),
  ('learning', 'attempted', 'missing'),
  ('learning', 'independently_scored', 'due_for_return'),
  ('learning', 'independently_scored', 'declined'),
  ('learning', 'independently_scored', 'missing'),
  ('learning', 'due_for_return', 'assessed'),
  ('learning', 'due_for_return', 'declined'),
  ('learning', 'due_for_return', 'missing');

CREATE TRIGGER state_transitions_no_update BEFORE UPDATE ON state_transitions
BEGIN
  SELECT RAISE(ABORT, 'the state machines are fixed');
END;

CREATE TRIGGER state_transitions_no_delete BEFORE DELETE ON state_transitions
BEGIN
  SELECT RAISE(ABORT, 'the state machines are fixed');
END;

-- ---------------------------------------------------------------- definitions
CREATE TABLE measurement_definitions (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  definition_key TEXT NOT NULL CHECK (length(trim(definition_key)) > 0),
  version INTEGER NOT NULL CHECK (version >= 1),
  kind TEXT NOT NULL CHECK (kind IN (
    'cash_collected', 'customer_time', 'handling_time', 'calendar_delay',
    'contribution', 'conversion', 'throughput')),
  unit TEXT NOT NULL CHECK (length(trim(unit)) > 0),
  minor_currency TEXT CHECK (
    minor_currency IS NULL
    OR (length(minor_currency) = 3 AND minor_currency NOT GLOB '*[^A-Z]*')),
  direction TEXT NOT NULL CHECK (direction IN ('higher_is_better', 'lower_is_better', 'neutral')),
  eligible_population TEXT NOT NULL CHECK (length(trim(eligible_population)) > 0),
  aggregation TEXT NOT NULL CHECK (aggregation IN (
    'sum', 'mean', 'median', 'count', 'ratio', 'min', 'max')),
  inclusion TEXT NOT NULL CHECK (length(trim(inclusion)) > 0),
  exclusion TEXT NOT NULL DEFAULT '',
  time_window TEXT NOT NULL CHECK (length(trim(time_window)) > 0),
  missing_data TEXT NOT NULL CHECK (missing_data IN (
    'exclude_and_report', 'report_unknown', 'carry_forward', 'fail_measurement')),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  UNIQUE (blueprint_id, definition_key, version),
  CHECK (kind NOT IN ('cash_collected', 'contribution') OR minor_currency IS NOT NULL)
) STRICT;

CREATE INDEX measurement_definitions_by_key ON measurement_definitions(blueprint_id, definition_key);

-- A new version is a new row numbered after the latest, of the same kind.
CREATE TRIGGER measurement_definitions_version_guard BEFORE INSERT ON measurement_definitions
WHEN NEW.version <> COALESCE(
  (SELECT MAX(version) FROM measurement_definitions
   WHERE blueprint_id = NEW.blueprint_id AND definition_key = NEW.definition_key), 0) + 1
  OR EXISTS (
    SELECT 1 FROM measurement_definitions
    WHERE blueprint_id = NEW.blueprint_id AND definition_key = NEW.definition_key
      AND version = NEW.version - 1 AND kind <> NEW.kind)
BEGIN
  SELECT RAISE(ABORT, 'a definition version follows the latest one and keeps its kind');
END;

CREATE TRIGGER measurement_definitions_no_update BEFORE UPDATE ON measurement_definitions
BEGIN
  SELECT RAISE(ABORT, 'a definition version is immutable; append a new version');
END;

CREATE TRIGGER measurement_definitions_no_delete BEFORE DELETE ON measurement_definitions
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a definition version is immutable; append a new version');
END;

-- ------------------------------------------------------------ trial measurements
CREATE TABLE trial_measurements (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  trial_id TEXT NOT NULL,
  definition_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('baseline', 'intervention')),
  period_start TEXT NOT NULL CHECK (length(period_start) >= 10),
  period_end TEXT NOT NULL CHECK (length(period_end) >= 10 AND period_end >= period_start),
  status TEXT NOT NULL CHECK (status IN ('observed', 'unknown')),
  quantity TEXT CHECK (
    quantity IS NULL OR (length(quantity) > 0 AND quantity NOT GLOB '*[^0-9.-]*')),
  numerator TEXT CHECK (
    numerator IS NULL OR (length(numerator) > 0 AND numerator NOT GLOB '*[^0-9.-]*')),
  denominator TEXT CHECK (
    denominator IS NULL OR (length(denominator) > 0 AND denominator NOT GLOB '*[^0-9.-]*')),
  unknown_reason TEXT,
  uncertainty_method TEXT,
  uncertainty_low TEXT,
  uncertainty_high TEXT,
  attribution_limits TEXT NOT NULL CHECK (length(trim(attribution_limits)) > 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  supersedes_id TEXT,
  recorded_by TEXT,
  recorded_by_ref TEXT,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, trial_id) REFERENCES trials(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, definition_id) REFERENCES measurement_definitions(blueprint_id, id),
  FOREIGN KEY (blueprint_id, supersedes_id) REFERENCES trial_measurements(blueprint_id, id),
  CHECK (
    (status = 'observed' AND unknown_reason IS NULL AND (
       (quantity IS NOT NULL AND numerator IS NULL AND denominator IS NULL)
       OR (quantity IS NULL AND numerator IS NOT NULL AND denominator IS NOT NULL)))
    OR (status = 'unknown' AND quantity IS NULL AND numerator IS NULL AND denominator IS NULL
        AND unknown_reason IS NOT NULL AND length(trim(unknown_reason)) > 0)),
  CHECK ((uncertainty_low IS NULL AND uncertainty_high IS NULL) OR uncertainty_method IS NOT NULL),
  CHECK (supersedes_id IS NULL OR supersedes_id <> id)
) STRICT;

CREATE INDEX trial_measurements_by_trial ON trial_measurements(trial_id, recorded_at);
CREATE UNIQUE INDEX trial_measurements_one_successor
  ON trial_measurements(supersedes_id) WHERE supersedes_id IS NOT NULL;

-- Money is whole minor units; a conversion is a numerator over a denominator; a
-- denominator is never zero (an empty cohort is "unknown", not zero); a
-- correction stays on the same trial, role and definition key.
CREATE TRIGGER trial_measurements_shape BEFORE INSERT ON trial_measurements
WHEN EXISTS (
  SELECT 1 FROM measurement_definitions d
  WHERE d.id = NEW.definition_id AND NEW.status = 'observed' AND (
    (d.kind IN ('cash_collected', 'contribution')
       AND (NEW.quantity IS NULL OR NEW.quantity GLOB '*[.]*'))
    OR (d.kind = 'conversion' AND NEW.numerator IS NULL)))
  OR (NEW.denominator IS NOT NULL AND NOT (NEW.denominator GLOB '*[1-9]*'))
  OR (NEW.supersedes_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM trial_measurements p
    WHERE p.id = NEW.supersedes_id AND p.trial_id = NEW.trial_id
      AND p.role = NEW.role AND NEW.revision = p.revision + 1
      AND (SELECT d1.definition_key FROM measurement_definitions d1 WHERE d1.id = p.definition_id)
        = (SELECT d2.definition_key FROM measurement_definitions d2 WHERE d2.id = NEW.definition_id)))
  OR (NEW.supersedes_id IS NULL AND NEW.revision <> 1)
BEGIN
  SELECT RAISE(ABORT, 'a measurement is typed: whole minor units for money, a numerator for a conversion, a nonzero denominator, and a correction stays on its trial');
END;

CREATE TRIGGER trial_measurements_no_update BEFORE UPDATE ON trial_measurements
BEGIN
  SELECT RAISE(ABORT, 'trial measurements are append-only; record a correction');
END;

CREATE TRIGGER trial_measurements_no_delete BEFORE DELETE ON trial_measurements
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'trial measurements are append-only; record a correction');
END;

-- Source version and row locator behind a figure.
CREATE TABLE trial_measurement_sources (
  measurement_id TEXT NOT NULL,
  blueprint_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  row_locator TEXT NOT NULL CHECK (length(trim(row_locator)) > 0),
  PRIMARY KEY (measurement_id, source_id, row_locator),
  FOREIGN KEY (blueprint_id, measurement_id) REFERENCES trial_measurements(blueprint_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, source_id) REFERENCES sources(blueprint_id, id)
) STRICT;

CREATE TRIGGER trial_measurement_sources_no_update BEFORE UPDATE ON trial_measurement_sources
BEGIN
  SELECT RAISE(ABORT, 'trial measurement sources are append-only');
END;

CREATE TRIGGER trial_measurement_sources_no_delete BEFORE DELETE ON trial_measurement_sources
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'trial measurement sources are append-only');
END;

-- ------------------------------------------------------- commercial / career
-- One row is one piece of evidence in an engagement (a buyer or an employer
-- chain). The state of the engagement is the kind of its latest row, and the
-- only moves allowed are the rows of state_transitions. An outcome (an order, an
-- invoice, a payment, a refund, an invitation, an offer) cannot be recorded
-- without a linked source version; a payment or refund must be separate evidence
-- from every earlier record of the engagement, and a refund cannot exceed what
-- was settled.
CREATE TABLE commercial_artifacts (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  engagement_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  track TEXT NOT NULL CHECK (track IN ('buyer', 'career')),
  kind TEXT NOT NULL CHECK (kind IN (
    'customer_problem', 'budget_owner_interview', 'sample_shared', 'scoped_offer',
    'signed_order', 'invoice', 'cash_receipt', 'refund',
    'submission', 'sample_reviewed', 'interview_feedback', 'invitation', 'offer',
    'acceptance', 'no_response', 'declined')),
  scope TEXT NOT NULL CHECK (length(trim(scope)) > 0),
  trial_id TEXT,
  evidence_source_id TEXT,
  evidence_label TEXT,
  permitted_excerpt TEXT,
  excerpt_permitted_by TEXT,
  amount_minor TEXT CHECK (
    amount_minor IS NULL
    OR (length(amount_minor) BETWEEN 1 AND 15 AND amount_minor NOT GLOB '*[^0-9]*')),
  currency TEXT CHECK (currency IS NULL OR (length(currency) = 3 AND currency NOT GLOB '*[^A-Z]*')),
  synthetic INTEGER NOT NULL DEFAULT 0 CHECK (synthetic IN (0, 1)),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  UNIQUE (engagement_id, seq),
  FOREIGN KEY (blueprint_id, engagement_id) REFERENCES commercial_artifacts(blueprint_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (blueprint_id, trial_id) REFERENCES trials(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, evidence_source_id) REFERENCES sources(blueprint_id, id),
  CHECK (evidence_source_id IS NOT NULL OR length(trim(COALESCE(evidence_label, ''))) > 0),
  CHECK (kind NOT IN (
      'signed_order', 'invoice', 'cash_receipt', 'refund', 'interview_feedback',
      'invitation', 'offer', 'acceptance')
    OR evidence_source_id IS NOT NULL),
  CHECK ((kind IN ('invoice', 'cash_receipt', 'refund')) = (amount_minor IS NOT NULL)
    OR kind IN ('scoped_offer', 'signed_order')),
  CHECK ((amount_minor IS NULL) = (currency IS NULL)),
  CHECK (amount_minor IS NULL
    OR kind IN ('scoped_offer', 'signed_order', 'invoice', 'cash_receipt', 'refund')),
  CHECK (permitted_excerpt IS NULL
    OR (length(trim(permitted_excerpt)) > 0 AND length(trim(COALESCE(excerpt_permitted_by, ''))) > 0))
) STRICT;

CREATE INDEX commercial_artifacts_by_trial ON commercial_artifacts(trial_id);

-- The next row of an engagement: numbered after the latest, of the same track as
-- its first row, and a legal move from the engagement's current state.
CREATE TRIGGER commercial_artifacts_transition BEFORE INSERT ON commercial_artifacts
WHEN NEW.seq <> COALESCE(
    (SELECT MAX(seq) FROM commercial_artifacts WHERE engagement_id = NEW.engagement_id), 0) + 1
  OR (NEW.seq = 1 AND NEW.engagement_id <> NEW.id)
  OR (NEW.seq > 1 AND NOT EXISTS (
    SELECT 1 FROM commercial_artifacts h
    WHERE h.id = NEW.engagement_id AND h.seq = 1 AND h.track = NEW.track))
  OR NOT EXISTS (
    SELECT 1 FROM state_transitions t
    WHERE t.machine = NEW.track
      AND t.from_state = COALESCE(
        (SELECT e.kind FROM commercial_artifacts e
         WHERE e.engagement_id = NEW.engagement_id ORDER BY e.seq DESC LIMIT 1), '')
      AND t.to_state = NEW.kind)
BEGIN
  SELECT RAISE(ABORT, 'that record does not follow the engagement current state');
END;

-- A payment is shown only by evidence separate from the invoice and from every
-- earlier record: the invoice is not proof that it was paid.
CREATE TRIGGER commercial_artifacts_separate_evidence BEFORE INSERT ON commercial_artifacts
WHEN NEW.kind IN ('cash_receipt', 'refund') AND EXISTS (
  SELECT 1 FROM commercial_artifacts e
  WHERE e.engagement_id = NEW.engagement_id AND e.evidence_source_id = NEW.evidence_source_id)
BEGIN
  SELECT RAISE(ABORT, 'a payment or refund needs evidence separate from the invoice and every earlier record');
END;

-- One currency per engagement, and a refund never exceeds what was settled.
CREATE TRIGGER commercial_artifacts_money BEFORE INSERT ON commercial_artifacts
WHEN (NEW.currency IS NOT NULL AND EXISTS (
    SELECT 1 FROM commercial_artifacts e
    WHERE e.engagement_id = NEW.engagement_id AND e.kind IN ('invoice', 'cash_receipt', 'refund')
      AND e.currency <> NEW.currency))
  OR (NEW.kind = 'refund' AND CAST(NEW.amount_minor AS INTEGER) > (
    SELECT COALESCE(SUM(CASE e.kind WHEN 'cash_receipt' THEN CAST(e.amount_minor AS INTEGER)
                                    WHEN 'refund' THEN -CAST(e.amount_minor AS INTEGER) END), 0)
    FROM commercial_artifacts e
    WHERE e.engagement_id = NEW.engagement_id AND e.kind IN ('cash_receipt', 'refund')))
BEGIN
  SELECT RAISE(ABORT, 'one currency per engagement, and a refund cannot exceed what was settled');
END;

CREATE TRIGGER commercial_artifacts_no_update BEFORE UPDATE ON commercial_artifacts
BEGIN
  SELECT RAISE(ABORT, 'a commercial artifact is append-only; record the next record of the engagement');
END;

CREATE TRIGGER commercial_artifacts_no_delete BEFORE DELETE ON commercial_artifacts
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a commercial artifact is append-only; record the next record of the engagement');
END;

-- ---------------------------------------------------------------- review events
CREATE TABLE review_events (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  subject_type TEXT NOT NULL CHECK (subject_type IN (
    'trial_measurement', 'trial_observation', 'commercial_artifact')),
  subject_id TEXT NOT NULL,
  subject_revision INTEGER NOT NULL CHECK (subject_revision >= 1),
  proposed_verdict TEXT NOT NULL CHECK (length(trim(proposed_verdict)) > 0),
  reviewer_role TEXT NOT NULL CHECK (reviewer_role IN ('operator', 'independent')),
  reviewer TEXT NOT NULL CHECK (length(trim(reviewer)) > 0),
  reviewer_ref TEXT,
  subject_recorder TEXT,
  subject_recorder_ref TEXT,
  independence TEXT NOT NULL CHECK (independence IN ('checked', 'not_claimed')),
  signed_off_scope TEXT NOT NULL CHECK (length(trim(signed_off_scope)) > 0),
  rationale TEXT NOT NULL CHECK (length(trim(rationale)) > 0),
  contrary_evidence TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('accepted', 'rejected', 'inconclusive')),
  original_value TEXT,
  reproduced_value TEXT,
  value_match INTEGER CHECK (value_match IS NULL OR value_match IN (0, 1)),
  mismatch_note TEXT,
  supersedes_review_id TEXT,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, supersedes_review_id) REFERENCES review_events(blueprint_id, id),
  CHECK ((reviewer_role = 'independent') = (independence = 'checked')),
  CHECK (independence <> 'checked' OR length(trim(COALESCE(subject_recorder, ''))) > 0),
  CHECK (value_match IS NOT 0 OR decision <> 'accepted'),
  CHECK (value_match IS NOT 0 OR length(trim(COALESCE(mismatch_note, ''))) > 0),
  CHECK (supersedes_review_id IS NULL OR supersedes_review_id <> id)
) STRICT;

CREATE INDEX review_events_by_subject ON review_events(subject_type, subject_id, recorded_at);
CREATE UNIQUE INDEX review_events_one_successor
  ON review_events(supersedes_review_id) WHERE supersedes_review_id IS NOT NULL;

-- The subject exists in this blueprint, a superseded review is about the same
-- subject, and an independent reviewer is not the person who recorded it.
CREATE TRIGGER review_events_ownership BEFORE INSERT ON review_events
WHEN NOT (CASE NEW.subject_type
    WHEN 'trial_measurement' THEN EXISTS (
      SELECT 1 FROM trial_measurements WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'trial_observation' THEN EXISTS (
      SELECT 1 FROM trial_observations o JOIN trials t ON t.id = o.trial_id
      WHERE o.id = NEW.subject_id AND t.blueprint_id = NEW.blueprint_id)
    WHEN 'commercial_artifact' THEN EXISTS (
      SELECT 1 FROM commercial_artifacts WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    ELSE 0 END)
  OR (NEW.supersedes_review_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM review_events r
    WHERE r.id = NEW.supersedes_review_id AND r.subject_type = NEW.subject_type
      AND r.subject_id = NEW.subject_id))
  OR (NEW.reviewer_role = 'independent'
    AND lower(trim(NEW.reviewer)) = lower(trim(COALESCE(NEW.subject_recorder, ''))))
BEGIN
  SELECT RAISE(ABORT, 'a review is about a subject of this blueprint, and an independent reviewer is not its recorder');
END;

-- A review that already stands for this subject, revision and reviewer is
-- replaced only by a review that names it.
CREATE TRIGGER review_events_standing BEFORE INSERT ON review_events
WHEN NEW.supersedes_review_id IS NULL AND EXISTS (
  SELECT 1 FROM review_events r
  WHERE r.subject_type = NEW.subject_type AND r.subject_id = NEW.subject_id
    AND r.subject_revision = NEW.subject_revision
    AND lower(trim(r.reviewer)) = lower(trim(NEW.reviewer)))
BEGIN
  SELECT RAISE(ABORT, 'this reviewer already reviewed that revision; record a superseding review');
END;

CREATE TRIGGER review_events_no_update BEFORE UPDATE ON review_events
BEGIN
  SELECT RAISE(ABORT, 'review events are append-only; record a superseding review');
END;

CREATE TRIGGER review_events_no_delete BEFORE DELETE ON review_events
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'review events are append-only; record a superseding review');
END;

-- ------------------------------------------------- learning evidence + assessments
ALTER TABLE assessments ADD COLUMN learner TEXT;
ALTER TABLE assessments ADD COLUMN learner_ref TEXT;

-- The row is the learner's first record; an amendment is a version row, an
-- assessor decision is a decision row. Nothing is rewritten.
CREATE TRIGGER assessments_no_update BEFORE UPDATE ON assessments
BEGIN
  SELECT RAISE(ABORT, 'an assessment is append-only; append a version or a decision');
END;

CREATE TRIGGER assessments_no_delete BEFORE DELETE ON assessments
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'an assessment is append-only; append a version or a decision');
END;

CREATE TABLE assessment_versions (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL,
  assessment_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 2),
  answer TEXT NOT NULL,
  answer_label TEXT,
  outcome_selected TEXT,
  score INTEGER CHECK (score IS NULL OR (score >= 0 AND score <= 5)),
  binding_correct INTEGER NOT NULL DEFAULT 0 CHECK (binding_correct IN (0, 1)),
  rubric_version TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  help_used_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(help_used_json)),
  follow_up TEXT NOT NULL CHECK (follow_up IN ('pending', 'returned', 'expired', 'absent')),
  amended_by TEXT,
  reason TEXT,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (assessment_id, version),
  FOREIGN KEY (blueprint_id, assessment_id) REFERENCES assessments(blueprint_id, id)
    ON DELETE CASCADE
) STRICT;

CREATE TRIGGER assessment_versions_sequence BEFORE INSERT ON assessment_versions
WHEN NEW.version <> COALESCE(
  (SELECT MAX(version) FROM assessment_versions WHERE assessment_id = NEW.assessment_id), 1) + 1
BEGIN
  SELECT RAISE(ABORT, 'an assessment version follows the latest one');
END;

CREATE TRIGGER assessment_versions_no_update BEFORE UPDATE ON assessment_versions
BEGIN
  SELECT RAISE(ABORT, 'assessment versions are append-only');
END;

CREATE TRIGGER assessment_versions_no_delete BEFORE DELETE ON assessment_versions
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'assessment versions are append-only');
END;

CREATE TABLE assessor_decisions (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL,
  assessment_id TEXT NOT NULL,
  assessment_version INTEGER NOT NULL CHECK (assessment_version >= 1),
  assessor TEXT NOT NULL CHECK (length(trim(assessor)) > 0),
  assessor_ref TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('accepted', 'revised', 'rejected')),
  note TEXT,
  independence TEXT NOT NULL CHECK (independence IN ('checked', 'learner_unrecorded')),
  supersedes_decision_id TEXT,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, assessment_id) REFERENCES assessments(blueprint_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, supersedes_decision_id) REFERENCES assessor_decisions(blueprint_id, id)
) STRICT;

CREATE INDEX assessor_decisions_by_assessment ON assessor_decisions(assessment_id, recorded_at);
CREATE UNIQUE INDEX assessor_decisions_one_successor
  ON assessor_decisions(supersedes_decision_id) WHERE supersedes_decision_id IS NOT NULL;

-- A decision recorded before this schema lives on the assessment row; it becomes
-- the first row of the decision history. Whether the assessor was the learner was
-- never recorded, so it is labelled rather than guessed.
INSERT INTO assessor_decisions(
  id, blueprint_id, assessment_id, assessment_version, assessor, decision, note,
  independence, recorded_at)
SELECT 'adec_' || id, blueprint_id, id, 1, assessor, assessor_decision, assessor_note,
       'learner_unrecorded', COALESCE(assessor_at, updated_at)
FROM assessments
WHERE assessor_decision IS NOT NULL AND length(trim(COALESCE(assessor, ''))) > 0;

-- The assessor is not the learner (a backstop to the stable-identity check), and
-- the decision names a version that exists.
CREATE TRIGGER assessor_decisions_independent BEFORE INSERT ON assessor_decisions
WHEN EXISTS (
  SELECT 1 FROM assessments a
  WHERE a.id = NEW.assessment_id AND a.learner IS NOT NULL
    AND lower(trim(a.learner)) = lower(trim(NEW.assessor)))
  OR (NEW.assessment_version > COALESCE(
    (SELECT MAX(version) FROM assessment_versions WHERE assessment_id = NEW.assessment_id), 1))
BEGIN
  SELECT RAISE(ABORT, 'the assessor must not be the learner, and must name an existing version');
END;

-- A later decision on the same assessment names the one it supersedes.
CREATE TRIGGER assessor_decisions_standing BEFORE INSERT ON assessor_decisions
WHEN NEW.supersedes_decision_id IS NULL AND EXISTS (
  SELECT 1 FROM assessor_decisions d WHERE d.assessment_id = NEW.assessment_id)
  OR (NEW.supersedes_decision_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM assessor_decisions d
    WHERE d.id = NEW.supersedes_decision_id AND d.assessment_id = NEW.assessment_id))
BEGIN
  SELECT RAISE(ABORT, 'a later decision supersedes the earlier decision on the same assessment');
END;

CREATE TRIGGER assessor_decisions_no_update BEFORE UPDATE ON assessor_decisions
BEGIN
  SELECT RAISE(ABORT, 'assessor decisions are append-only');
END;

CREATE TRIGGER assessor_decisions_no_delete BEFORE DELETE ON assessor_decisions
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'assessor decisions are append-only');
END;

CREATE TABLE learning_records (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  learner TEXT NOT NULL CHECK (length(trim(learner)) > 0),
  learner_ref TEXT,
  case_key TEXT NOT NULL CHECK (length(trim(case_key)) > 0),
  session_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id)
) STRICT;

CREATE TRIGGER learning_records_no_update BEFORE UPDATE ON learning_records
BEGIN
  SELECT RAISE(ABORT, 'a learning record is append-only; append a state event');
END;

CREATE TRIGGER learning_records_no_delete BEFORE DELETE ON learning_records
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a learning record is append-only; append a state event');
END;

CREATE TABLE learning_events (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL,
  learning_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  state TEXT NOT NULL CHECK (state IN (
    'invited', 'started', 'attempted', 'independently_scored', 'due_for_return',
    'assessed', 'declined', 'missing')),
  attempt_mode TEXT CHECK (attempt_mode IS NULL OR attempt_mode IN ('unaided', 'assisted')),
  due_at TEXT,
  assessment_id TEXT,
  note TEXT,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (learning_id, seq),
  FOREIGN KEY (blueprint_id, learning_id) REFERENCES learning_records(blueprint_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, assessment_id) REFERENCES assessments(blueprint_id, id),
  CHECK ((state = 'attempted') = (attempt_mode IS NOT NULL)),
  CHECK (state <> 'due_for_return' OR (due_at IS NOT NULL AND length(trim(due_at)) >= 10)),
  CHECK (state NOT IN ('independently_scored', 'assessed') OR assessment_id IS NOT NULL)
) STRICT;

CREATE TRIGGER learning_events_transition BEFORE INSERT ON learning_events
WHEN NEW.seq <> COALESCE(
    (SELECT MAX(seq) FROM learning_events WHERE learning_id = NEW.learning_id), 0) + 1
  OR NOT EXISTS (
    SELECT 1 FROM state_transitions t
    WHERE t.machine = 'learning'
      AND t.from_state = COALESCE(
        (SELECT e.state FROM learning_events e
         WHERE e.learning_id = NEW.learning_id ORDER BY e.seq DESC LIMIT 1), '')
      AND t.to_state = NEW.state)
BEGIN
  SELECT RAISE(ABORT, 'that learning state does not follow the current one');
END;

CREATE TRIGGER learning_events_no_update BEFORE UPDATE ON learning_events
BEGIN
  SELECT RAISE(ABORT, 'learning events are append-only');
END;

CREATE TRIGGER learning_events_no_delete BEFORE DELETE ON learning_events
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'learning events are append-only');
END;

-- ------------------------------------------------------------ UX-09 protocol
-- The session row is the private, cancellable draft; finalizing appends a dated
-- assessment that is never rewritten.
ALTER TABLE protocol_sessions ADD COLUMN draft_state TEXT NOT NULL DEFAULT 'open' CHECK (draft_state IN ('open', 'cancelled'));
ALTER TABLE protocol_sessions ADD COLUMN context_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(context_json));
ALTER TABLE protocol_sessions ADD COLUMN autosaved_at TEXT;

CREATE TABLE protocol_assessments (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  protocol_session_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  branch_revision INTEGER NOT NULL CHECK (branch_revision >= 0),
  decision_run_id TEXT,
  case_key TEXT NOT NULL CHECK (length(trim(case_key)) > 0),
  reviewer_role TEXT NOT NULL CHECK (reviewer_role IN ('self', 'operator', 'independent', 'practitioner')),
  observed_at TEXT NOT NULL CHECK (length(observed_at) >= 10),
  prompts_json TEXT NOT NULL CHECK (json_valid(prompts_json) AND json_type(prompts_json) = 'array'),
  rubric_version TEXT NOT NULL,
  consent TEXT NOT NULL CHECK (consent IN ('granted', 'not_granted', 'not_recorded')),
  evidence_visibility TEXT NOT NULL CHECK (evidence_visibility IN ('private', 'shareable', 'unknown')),
  answers_json TEXT NOT NULL CHECK (json_valid(answers_json)),
  marks_json TEXT NOT NULL CHECK (json_valid(marks_json)),
  notes_json TEXT NOT NULL CHECK (json_valid(notes_json)),
  unanswered TEXT NOT NULL,
  next_evidence TEXT NOT NULL,
  outcome TEXT NOT NULL,
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  record_digest TEXT NOT NULL,
  supersedes_id TEXT,
  request_key TEXT,
  request_digest TEXT,
  recorded_by TEXT,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, protocol_session_id) REFERENCES protocol_sessions(blueprint_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, branch_id) REFERENCES branches(blueprint_id, id),
  FOREIGN KEY (blueprint_id, decision_run_id) REFERENCES decision_runs(blueprint_id, id),
  FOREIGN KEY (blueprint_id, supersedes_id) REFERENCES protocol_assessments(blueprint_id, id),
  CHECK (supersedes_id IS NULL OR supersedes_id <> id)
) STRICT;

CREATE INDEX protocol_assessments_by_session ON protocol_assessments(blueprint_id, session_id, recorded_at);
CREATE UNIQUE INDEX protocol_assessments_request_key
  ON protocol_assessments(blueprint_id, request_key) WHERE request_key IS NOT NULL;
CREATE UNIQUE INDEX protocol_assessments_one_successor
  ON protocol_assessments(supersedes_id) WHERE supersedes_id IS NOT NULL;

-- An amendment replaces an earlier assessment of the same case, never another case.
CREATE TRIGGER protocol_assessments_supersede BEFORE INSERT ON protocol_assessments
WHEN NEW.supersedes_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM protocol_assessments p WHERE p.id = NEW.supersedes_id AND p.case_key = NEW.case_key)
BEGIN
  SELECT RAISE(ABORT, 'an amendment supersedes an assessment of the same case');
END;

-- A second assessment of the same case in one session is an amendment: it names
-- the one it supersedes.
CREATE TRIGGER protocol_assessments_one_current BEFORE INSERT ON protocol_assessments
WHEN NEW.supersedes_id IS NULL AND EXISTS (
  SELECT 1 FROM protocol_assessments p
  WHERE p.blueprint_id = NEW.blueprint_id AND p.session_id = NEW.session_id
    AND p.case_key = NEW.case_key)
BEGIN
  SELECT RAISE(ABORT, 'this case already has an assessment; amend it with a superseding one');
END;

CREATE TRIGGER protocol_assessments_no_update BEFORE UPDATE ON protocol_assessments
BEGIN
  SELECT RAISE(ABORT, 'a protocol assessment is append-only; amend with a superseding one');
END;

CREATE TRIGGER protocol_assessments_no_delete BEFORE DELETE ON protocol_assessments
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a protocol assessment is append-only; amend with a superseding one');
END;

-- Joining an assessment to a trial freezes the practice context it came from.
CREATE TABLE protocol_trial_links (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL,
  protocol_assessment_id TEXT NOT NULL,
  trial_id TEXT NOT NULL,
  practice_context_json TEXT NOT NULL CHECK (json_valid(practice_context_json)),
  joined_by TEXT,
  joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (protocol_assessment_id, trial_id),
  FOREIGN KEY (blueprint_id, protocol_assessment_id) REFERENCES protocol_assessments(blueprint_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, trial_id) REFERENCES trials(blueprint_id, id) ON DELETE CASCADE
) STRICT;

CREATE TRIGGER protocol_trial_links_no_update BEFORE UPDATE ON protocol_trial_links
BEGIN
  SELECT RAISE(ABORT, 'a trial join keeps its original practice context');
END;

CREATE TRIGGER protocol_trial_links_no_delete BEFORE DELETE ON protocol_trial_links
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a trial join keeps its original practice context');
END;
