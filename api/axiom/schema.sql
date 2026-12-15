-- Run once on a new local database. Open every subsequent connection with
-- PRAGMA foreign_keys = ON before starting any transaction.
PRAGMA foreign_keys = ON;
BEGIN;

CREATE TABLE blueprints (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('business', 'career', 'workflow'))
) STRICT;

CREATE TABLE branches (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Baseline',
  parent_id TEXT,
  parent_rev INTEGER,
  rev INTEGER NOT NULL DEFAULT 0 CHECK (rev >= 0),
  graph_json TEXT NOT NULL CHECK (
    json_valid(graph_json) AND json_type(graph_json) = 'object'
    AND json_type(graph_json, '$.nodes') IS 'array'
    AND json_type(graph_json, '$.edges') IS 'array'
  ),
  UNIQUE (blueprint_id, id),
  CHECK (parent_id IS NULL AND parent_rev IS NULL
      OR parent_id IS NOT NULL AND parent_id <> id AND parent_rev IS NOT NULL AND parent_rev >= 0),
  FOREIGN KEY (blueprint_id, parent_id) REFERENCES branches(blueprint_id, id)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE UNIQUE INDEX one_baseline ON branches(blueprint_id) WHERE parent_id IS NULL;

-- Lock ownership and fork origin; all ordinary snapshot updates advance one revision.
CREATE TRIGGER branch_update_guard BEFORE UPDATE ON branches
WHEN NEW.id IS NOT OLD.id OR NEW.blueprint_id IS NOT OLD.blueprint_id
  OR NEW.parent_id IS NOT OLD.parent_id OR NEW.parent_rev IS NOT OLD.parent_rev
  OR NEW.rev <> OLD.rev + 1
BEGIN
  SELECT RAISE(ABORT, 'branch identity is immutable and revision must advance by one');
END;

CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  source_key TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  title TEXT NOT NULL,
  author TEXT,
  source_type TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  as_of TEXT,
  url TEXT,
  source_text TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*'),
  share_scope TEXT NOT NULL DEFAULT 'private' CHECK (share_scope IN ('private', 'shareable')),
  -- DATA-3: why it was collected, where and when it applies, who owns it and
  -- how often it must be refreshed.
  purpose TEXT,
  region TEXT,
  applicable_period TEXT,
  owner_role TEXT,
  refresh_policy TEXT,
  UNIQUE (blueprint_id, id),
  UNIQUE (blueprint_id, source_key, version)
) STRICT;

-- Permission can be withdrawn on an existing version. A content or metadata
-- correction gets a new row, a new ID and a newly computed UTF-8 digest.
CREATE TRIGGER source_version_guard
BEFORE UPDATE OF id, blueprint_id, source_key, version, title, author, source_type,
  captured_at, as_of, url, source_text, sha256 ON sources
BEGIN
  SELECT RAISE(ABORT, 'append a new source version');
END;

CREATE TABLE field_logs (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  branch_rev INTEGER NOT NULL CHECK (branch_rev >= 0),
  node_id TEXT NOT NULL,
  input_key TEXT,
  source_id TEXT,
  observed_at TEXT NOT NULL,
  contact_role TEXT,
  question_id TEXT,
  source_type TEXT NOT NULL CHECK (
    source_type IN ('synthetic', 'public_document', 'operator_report', 'observed_record')
  ),
  sample_scope TEXT NOT NULL,
  observation TEXT NOT NULL,
  value_text TEXT,
  unit TEXT,
  numerator INTEGER CHECK (numerator >= 0),
  denominator INTEGER CHECK (denominator > 0),
  verdict TEXT NOT NULL CHECK (verdict IN ('supported', 'contradicted', 'unresolved')),
  share_scope TEXT NOT NULL DEFAULT 'private' CHECK (share_scope IN ('private', 'shareable')),
  CHECK (value_text IS NULL OR unit IS NOT NULL),
  CHECK (numerator IS NULL OR denominator IS NULL OR numerator <= denominator),
  FOREIGN KEY (blueprint_id, branch_id) REFERENCES branches(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, source_id) REFERENCES sources(blueprint_id, id)
) STRICT;

CREATE TABLE drill_attempts (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  branch_rev INTEGER NOT NULL CHECK (branch_rev >= 0),
  node_id TEXT NOT NULL,
  source_id TEXT,
  phase TEXT NOT NULL CHECK (phase IN ('mechanism', 'transfer')),
  family TEXT NOT NULL,
  variant_id TEXT NOT NULL,
  input_fingerprint TEXT NOT NULL,
  answers_json TEXT NOT NULL CHECK (json_valid(answers_json)),
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 2),
  assisted INTEGER NOT NULL CHECK (assisted IN (0, 1)),
  -- Handbook 8: "Save confidence and explanation before revealing feedback."
  confidence TEXT CHECK (confidence IN ('guess', 'unsure', 'fairly', 'certain')),
  practice_case_id TEXT,
  explanation TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (blueprint_id, branch_id) REFERENCES branches(blueprint_id, id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, source_id) REFERENCES sources(blueprint_id, id)
) STRICT;

-- Check the graph anchor on append. Later node edits keep historical observations.
CREATE TRIGGER field_anchor_guard BEFORE INSERT ON field_logs
WHEN NOT EXISTS (
  SELECT 1 FROM branches b, json_each(b.graph_json, '$.nodes') n
  WHERE b.blueprint_id=NEW.blueprint_id AND b.id=NEW.branch_id
    AND b.rev=NEW.branch_rev AND json_extract(n.value,'$.id')=NEW.node_id
)
BEGIN
  SELECT RAISE(ABORT, 'field log requires a current node in this branch');
END;

CREATE TRIGGER drill_anchor_guard BEFORE INSERT ON drill_attempts
WHEN NOT EXISTS (
  SELECT 1 FROM branches b, json_each(b.graph_json, '$.nodes') n
  WHERE b.blueprint_id=NEW.blueprint_id AND b.id=NEW.branch_id
    AND b.rev=NEW.branch_rev AND json_extract(n.value,'$.id')=NEW.node_id
)
BEGIN
  SELECT RAISE(ABORT, 'drill requires a current node in this branch');
END;

-- Only accounting metadata belongs here. Deleting a project leaves the local
-- daily total intact and clears the reference to the deleted blueprint.
CREATE TABLE ai_runs (
  request_id TEXT PRIMARY KEY,
  blueprint_id TEXT REFERENCES blueprints(id) ON DELETE SET NULL,
  request_hash TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('deconstruct','challenge','rewire','drill','battle-card','audit','stress','teach-defend')),
  budget_day TEXT NOT NULL,
  reserved_microusd INTEGER NOT NULL CHECK (reserved_microusd >= 0),
  charged_microusd INTEGER CHECK (charged_microusd >= 0),
  status TEXT NOT NULL CHECK (status IN ('reserved','uncertain','settled')),
  CHECK (status = 'settled' AND charged_microusd IS NOT NULL
      OR status <> 'settled' AND charged_microusd IS NULL)
) STRICT;
CREATE INDEX ai_runs_by_day ON ai_runs(budget_day);

-- One committed import per (blueprint, fingerprint). The row is the receipt:
-- a retry of the same file and mapping returns it instead of importing twice.
CREATE TABLE imports (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^a-f0-9]*'),
  mapping_json TEXT NOT NULL CHECK (json_valid(mapping_json)),
  source_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('committed', 'quarantined')),
  rows_total INTEGER NOT NULL CHECK (rows_total >= 0),
  rows_imported INTEGER NOT NULL CHECK (rows_imported >= 0),
  rows_excluded INTEGER NOT NULL CHECK (rows_excluded >= 0),
  rows_quarantined INTEGER NOT NULL CHECK (rows_quarantined >= 0),
  cases INTEGER NOT NULL CHECK (cases >= 0),
  units INTEGER NOT NULL CHECK (units >= 0),
  value_minor INTEGER NOT NULL CHECK (value_minor >= 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  -- DATA-2: the resolved file scope (shareable only with header-wide coverage).
  share_scope TEXT NOT NULL DEFAULT 'private'
    CHECK (share_scope IN ('private', 'shareable')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- W9-R2: the decimal places the stored minor units were scaled by. Rows imported before schema
  -- 38 were all scaled by two places, whatever their currency, and keep 2.
  price_exponent INTEGER NOT NULL DEFAULT 2 CHECK (price_exponent BETWEEN 0 AND 4),
  UNIQUE (blueprint_id, fingerprint),
  FOREIGN KEY (blueprint_id, source_id) REFERENCES sources(blueprint_id, id)
) STRICT;

-- A large import is streamed to a bounded staging file first: the row records
-- the bytes and digest, and a cancel removes the file and leaves the branch alone.
CREATE TABLE import_staging (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*'),
  state TEXT NOT NULL CHECK (state IN ('staged', 'previewed', 'committed', 'cancelled')),
  -- DATA-2: the receipt this stage produced, the mapping it used, and a
  -- compare-and-swap claim that keeps cancel and commit from both winning.
  receipt_import_id TEXT,
  mapping_digest TEXT,
  claim TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE INDEX import_staging_by_blueprint ON import_staging(blueprint_id, state);

-- The observed trace: one row per imported case event, written once at commit.
CREATE TABLE case_events (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  import_id TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  case_key TEXT NOT NULL,
  event_identity TEXT NOT NULL,
  activity TEXT NOT NULL,
  recorded_at TEXT,
  lifecycle TEXT NOT NULL CHECK (lifecycle IN ('observed', 'start', 'complete', 'cancel')),
  role TEXT,
  row_locator TEXT NOT NULL,
  ordering TEXT NOT NULL CHECK (ordering IN ('known', 'tie', 'unknown')),
  -- Handbook 4 line 191: a purchase order with several items, or an application
  -- with several offers, needs the parent relationship stored beside the child.
  parent_key TEXT,
  object_type TEXT NOT NULL DEFAULT 'case',
  -- DATA-1: the disposition of the row this event came from, and whether its
  -- amounts may enter economics. A quarantined amount still has a trace.
  disposition TEXT NOT NULL DEFAULT 'eligible'
    CHECK (disposition IN ('eligible', 'cancellation', 'quarantined', 'excluded')),
  purpose TEXT NOT NULL DEFAULT 'trace' CHECK (purpose IN ('trace', 'trace_only')),
  amounts_usable INTEGER NOT NULL DEFAULT 1 CHECK (amounts_usable IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- R5-1: the physical line range and the record ordinal of the source row; NULL
  -- for an event written before they were stored.
  line_start INTEGER CHECK (line_start IS NULL OR line_start >= 1),
  line_end INTEGER CHECK (line_end IS NULL OR line_end >= 1),
  record_ordinal INTEGER CHECK (record_ordinal IS NULL OR record_ordinal >= 1),
  -- R6-2: the normalized UTC instant of recorded_at (whole microseconds since the
  -- epoch). recorded_at is the raw cell and does not sort as text; NULL for an
  -- event stored before 032 (the reader recomputes it from the import's mapping).
  recorded_instant INTEGER
) STRICT;

CREATE INDEX case_events_by_case ON case_events(blueprint_id, case_key);
CREATE INDEX case_events_by_parent ON case_events(blueprint_id, parent_key);

-- DATA-3: many-to-many object links. One event can identify several objects (a
-- shipment handling event covering two orders); one object can appear in many
-- events. Counting the event once is what keeps the cost at the right grain.
CREATE TABLE event_objects (
  event_id TEXT NOT NULL REFERENCES case_events(id) ON DELETE CASCADE,
  import_id TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_key TEXT NOT NULL,
  relationship TEXT NOT NULL DEFAULT 'involves',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (event_id, object_type, object_key)
) STRICT;

CREATE INDEX event_objects_by_object ON event_objects(object_type, object_key);

-- A published comparison is a frozen run: both revisions, the metric, the
-- engine version, the computed output and the canonical inputs it was evaluated
-- on. Capturing branch_id + rev alone cannot reproduce a graph that a later save
-- overwrites, so the snapshots and the input fingerprint are stored here.
CREATE TABLE decision_runs (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  baseline_branch_id TEXT NOT NULL,
  baseline_rev INTEGER NOT NULL CHECK (baseline_rev >= 0),
  candidate_branch_id TEXT NOT NULL,
  candidate_rev INTEGER NOT NULL CHECK (candidate_rev >= 0),
  metric TEXT NOT NULL,
  engine_version TEXT NOT NULL,
  output_json TEXT NOT NULL CHECK (json_valid(output_json)),
  baseline_snapshot_json TEXT,
  candidate_snapshot_json TEXT,
  contract_json TEXT,
  evidence_manifest_json TEXT,
  case_set_json TEXT,
  input_fingerprint TEXT,
  policy_version TEXT,
  verification_status TEXT NOT NULL DEFAULT 'historical_unverified'
    CHECK (verification_status IN ('verified', 'historical_unverified', 'mismatch')),
  verification_json TEXT,
  request_key TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (blueprint_id, baseline_branch_id) REFERENCES branches(blueprint_id, id),
  FOREIGN KEY (blueprint_id, candidate_branch_id) REFERENCES branches(blueprint_id, id)
) STRICT;

CREATE INDEX decision_runs_by_fingerprint ON decision_runs(blueprint_id, input_fingerprint);
-- A client retry with the same key returns the recorded run (M1.3).
CREATE UNIQUE INDEX decision_runs_request_key
  ON decision_runs(blueprint_id, request_key) WHERE request_key IS NOT NULL;

-- Every amendment to a trial is kept: the current observation is on the trial,
-- and the history is here, dated, with the verdict it carried at that moment.
CREATE TABLE trial_observations (
  id TEXT PRIMARY KEY,
  trial_id TEXT NOT NULL REFERENCES trials(id) ON DELETE CASCADE,
  observed TEXT,
  operator_verdict TEXT NOT NULL DEFAULT 'pending'
    CHECK (operator_verdict IN ('pending','retain','revise','retire')),
  -- M6.2: typed measurements, provenance, status and an independent review.
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','failure','inconclusive','stopped','corrected','verified','disputed')),
  measurements_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(measurements_json)),
  provenance_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(provenance_json)),
  recorded_by TEXT,
  reviewer TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  supersedes TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE INDEX trial_observations_by_trial ON trial_observations(trial_id, recorded_at);

-- A bounded field trial is declared before its outcome is known, then amended
-- with observations. A model may summarize it; it cannot fill an unobserved
-- outcome, so "observed" stays NULL until a person records one.
CREATE TABLE trials (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  decision_run_id TEXT REFERENCES decision_runs(id) ON DELETE SET NULL,
  basis TEXT NOT NULL CHECK (basis IN ('synthetic_example','operator_replay','live_trial')),
  owner_role TEXT NOT NULL,
  question TEXT NOT NULL,
  eligible TEXT NOT NULL,
  excluded TEXT NOT NULL,
  sample_rule TEXT NOT NULL,
  prediction TEXT NOT NULL,
  rival TEXT NOT NULL,
  measures_json TEXT NOT NULL CHECK (json_valid(measures_json)),
  stop_if TEXT NOT NULL,
  observed TEXT,
  operator_verdict TEXT NOT NULL DEFAULT 'pending'
    CHECK (operator_verdict IN ('pending','retain','revise','retire')),
  next_review TEXT,
  -- Handbook section 8: the controls a live trial must agree before it starts.
  approver TEXT,
  stopper TEXT,
  period TEXT,
  exception_handling TEXT,
  rollback TEXT,
  -- M6.1: preregistration. What is compared, against which baseline, by which
  -- threshold and method, on what schedule, who holds the data and the review
  -- date, and how the shifted burden is measured.
  threshold TEXT,
  baseline TEXT,
  comparison_method TEXT,
  schedule TEXT,
  data_custodian TEXT,
  shifted_burden TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

-- M6.1 / D-43: amendments to a live trial's preregistration are appended with their
-- reason; observations and amendments are physically append-only.
CREATE TABLE trial_amendments (
  id TEXT PRIMARY KEY,
  trial_id TEXT NOT NULL REFERENCES trials(id) ON DELETE CASCADE,
  field TEXT NOT NULL CHECK (field IN (
    'threshold','baseline','comparison_method','schedule','data_custodian',
    'shifted_burden','next_review','approver','stopper','period',
    'exception_handling','rollback')),
  previous_value TEXT,
  new_value TEXT NOT NULL CHECK (length(trim(new_value)) > 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  amended_by TEXT,
  amended_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- R3-2: set by the server when an observation, measurement or verdict already
  -- existed and the field is an authority or a threshold; never by the caller.
  after_data INTEGER NOT NULL DEFAULT 0 CHECK (after_data IN (0, 1))
) STRICT;

CREATE INDEX trial_amendments_by_trial ON trial_amendments(trial_id, amended_at);

-- Rows are never rewritten. A delete is refused unless the whole trial is being
-- removed (the cascade runs after the parent row is gone).
CREATE TRIGGER trial_observations_no_update BEFORE UPDATE ON trial_observations
BEGIN
  SELECT RAISE(ABORT, 'trial observations are append-only; record a correction');
END;

CREATE TRIGGER trial_observations_no_delete BEFORE DELETE ON trial_observations
WHEN EXISTS (SELECT 1 FROM trials WHERE id = OLD.trial_id)
BEGIN
  SELECT RAISE(ABORT, 'trial observations are append-only; record a correction');
END;

CREATE TRIGGER trial_amendments_no_update BEFORE UPDATE ON trial_amendments
BEGIN
  SELECT RAISE(ABORT, 'trial amendments are append-only');
END;

CREATE TRIGGER trial_amendments_no_delete BEFORE DELETE ON trial_amendments
WHEN EXISTS (SELECT 1 FROM trials WHERE id = OLD.trial_id)
BEGIN
  SELECT RAISE(ABORT, 'trial amendments are append-only');
END;

-- F09: the field-experience protocol is a persisted session record. One row per
-- notebook and browser session, saved explicitly and restored on return.
CREATE TABLE protocol_sessions (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  branch_id TEXT,
  session_id TEXT NOT NULL,
  answers_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(answers_json)),
  marks_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(marks_json)),
  notes_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(notes_json)),
  unanswered TEXT NOT NULL DEFAULT '',
  next_evidence TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL DEFAULT 'not yet observed',
  record_json TEXT CHECK (record_json IS NULL OR json_valid(record_json)),
  -- F09 follow-up: the version a save read, the digest the record was scored
  -- against, and the rubric that produced it.
  version INTEGER NOT NULL DEFAULT 1,
  record_digest TEXT,
  rubric_version TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- UX-09: the row is the private, cancellable draft; finalizing appends a dated
  -- protocol assessment that is never rewritten.
  draft_state TEXT NOT NULL DEFAULT 'open' CHECK (draft_state IN ('open', 'cancelled')),
  context_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(context_json)),
  autosaved_at TEXT,
  -- UX-09 follow-up (schema 36): one draft per case, and the practice context as
  -- typed columns instead of text carried inside the answers. A row written before
  -- schema 36 has practice_typed = 0: its observer, assistance and evidence are read
  -- from the legacy `__practice` answers key and never copied into these columns.
  case_key TEXT NOT NULL DEFAULT '',
  decision_run_id TEXT,
  reviewer_role TEXT CHECK (reviewer_role IS NULL OR reviewer_role IN ('self', 'operator', 'independent', 'practitioner')),
  observed_at TEXT CHECK (observed_at IS NULL OR length(observed_at) >= 10),
  consent TEXT CHECK (consent IS NULL OR consent IN ('granted', 'not_granted', 'not_recorded')),
  evidence_visibility TEXT CHECK (evidence_visibility IS NULL OR evidence_visibility IN ('private', 'shareable', 'unknown')),
  observer TEXT,
  started_at TEXT CHECK (started_at IS NULL OR length(started_at) >= 10),
  active_ms INTEGER NOT NULL DEFAULT 0 CHECK (active_ms >= 0),
  assistance_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(assistance_json) AND json_type(assistance_json) = 'array'),
  practice_typed INTEGER NOT NULL DEFAULT 0 CHECK (practice_typed IN (0, 1)),
  UNIQUE (blueprint_id, session_id, case_key),
  FOREIGN KEY (blueprint_id, decision_run_id) REFERENCES decision_runs(blueprint_id, id)
) STRICT;

-- M7.1: an assessment is attributable to its case and session, keeps the rubric
-- and revision it was graded against, the help used, the follow-up state, and an
-- independent assessor decision that never overwrites the learner's record.
CREATE TABLE assessments (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  branch_id TEXT,
  session_id TEXT NOT NULL,
  case_key TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  -- The first answer and score survive later amendments (M7.1).
  first_answer TEXT,
  first_score INTEGER,
  answer_label TEXT,
  outcome_selected TEXT,
  score INTEGER CHECK (score IS NULL OR (score >= 0 AND score <= 5)),
  binding_correct INTEGER NOT NULL DEFAULT 0 CHECK (binding_correct IN (0, 1)),
  rubric_version TEXT NOT NULL DEFAULT 'axiom-predict/1',
  revision INTEGER NOT NULL DEFAULT 0,
  help_used_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(help_used_json)),
  follow_up TEXT NOT NULL DEFAULT 'pending'
    CHECK (follow_up IN ('pending', 'returned', 'expired', 'absent')),
  assessor TEXT,
  assessor_decision TEXT CHECK (assessor_decision IN ('accepted', 'revised', 'rejected')),
  assessor_note TEXT,
  assessor_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  learner TEXT,
  learner_ref TEXT,
  -- W9-R2: when the answer was given, if that was before it was entered (paper before the session).
  observed_at TEXT CHECK (observed_at IS NULL OR length(observed_at) >= 10)
) STRICT;

CREATE INDEX assessments_by_case ON assessments(blueprint_id, case_key, created_at);
CREATE INDEX assessments_by_session ON assessments(blueprint_id, session_id);

-- M6.3: a reviewed, redacted abstraction of an outcome that another company can
-- find and apply locally. No price, buyer name, worker identity or savings claim.
CREATE TABLE outcome_patterns (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  trial_id TEXT REFERENCES trials(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  mechanism TEXT NOT NULL,
  sector TEXT NOT NULL,
  cohort TEXT NOT NULL,
  unit TEXT NOT NULL,
  scale TEXT NOT NULL,
  -- "constraint" is a reserved word in SQLite, so the column carries the label.
  constraint_label TEXT NOT NULL,
  proof_level TEXT NOT NULL
    CHECK (proof_level IN ('reviewed', 'observed', 'assumed', 'inferred')),
  outcome TEXT NOT NULL CHECK (outcome IN ('failed', 'inconclusive', 'favorable')),
  pattern TEXT NOT NULL,
  applicability_questions_json TEXT NOT NULL
    CHECK (json_valid(applicability_questions_json)),
  transferable INTEGER NOT NULL DEFAULT 0 CHECK (transferable IN (0, 1)),
  limitations TEXT NOT NULL,
  review_status TEXT NOT NULL DEFAULT 'draft' CHECK (review_status IN ('draft', 'reviewed')),
  reviewer TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- PROOF-3 / D-56: the sample behind the result, counted under one definition and
  -- period; two patterns pool only when those agree. NULL means no sample recorded.
  numerator INTEGER CHECK (numerator IS NULL OR numerator >= 0),
  denominator INTEGER CHECK (denominator IS NULL OR denominator > 0),
  measure_key TEXT NOT NULL DEFAULT '',
  period TEXT NOT NULL DEFAULT '',
  sample_note TEXT NOT NULL DEFAULT '',
  adverse_cases TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE INDEX outcome_patterns_by_index ON outcome_patterns(mechanism, sector, unit);
CREATE INDEX outcome_patterns_by_cohort_scale ON outcome_patterns(cohort, scale);

CREATE TABLE outcome_hypotheses (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  pattern_id TEXT NOT NULL REFERENCES outcome_patterns(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  question TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'parked', 'tested')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

-- Claim dependencies (handbook section 4 and 5): the reviewed parent behind a
-- dependent field, calculation, document or selection. A private or unknown
-- parent blocks outward release of the child; an unknown parent is recorded as
-- unknown rather than guessed.
CREATE TABLE claim_dependencies (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL,
  child_kind TEXT NOT NULL CHECK (child_kind IN ('field','calculation','document','selection')),
  child_id TEXT NOT NULL,
  child_path TEXT NOT NULL DEFAULT '',
  parent_kind TEXT NOT NULL CHECK (parent_kind IN ('field_log','source','source_span','field','calculation')),
  parent_id TEXT NOT NULL,
  parent_field TEXT,
  reviewed_scope TEXT NOT NULL CHECK (reviewed_scope IN ('private','shareable','unknown')),
  permission TEXT NOT NULL CHECK (permission IN ('private','shareable','unknown')),
  reviewer TEXT,
  reviewed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  note TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE INDEX claim_dependencies_by_child ON claim_dependencies(blueprint_id, child_kind, child_id);
CREATE INDEX claim_dependencies_by_parent ON claim_dependencies(parent_kind, parent_id);
-- Scoped by blueprint: two projects may each attach their own cards, and a
-- project-owned link must never collide across projects (handbook 4, line 191).
CREATE UNIQUE INDEX claim_dependencies_unique
  ON claim_dependencies(blueprint_id, child_kind, child_id, child_path, parent_kind, parent_id);

-- W3a / PROOF-1 (schema 26): measurement definitions, trial measurements, review
-- events, commercial and career artifacts, learning-evidence states, appended
-- assessment versions and decisions, and appended protocol assessments.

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
  -- UX-12: the day the event happened, apart from the day it was entered. NULL on
  -- rows written before schema 37; required for an invoice, a payment or a refund.
  occurred_on TEXT CHECK (occurred_on IS NULL
    OR (length(occurred_on) = 10
        AND occurred_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')),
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
    WHERE e.engagement_id = NEW.engagement_id AND e.kind IN ('scoped_offer', 'signed_order', 'invoice', 'cash_receipt', 'refund')
      AND e.currency <> NEW.currency))
  OR (NEW.kind = 'refund' AND CAST(NEW.amount_minor AS INTEGER) > (
    SELECT COALESCE(SUM(CASE e.kind WHEN 'cash_receipt' THEN CAST(e.amount_minor AS INTEGER)
                                    WHEN 'refund' THEN -CAST(e.amount_minor AS INTEGER) END), 0)
    FROM commercial_artifacts e
    WHERE e.engagement_id = NEW.engagement_id AND e.kind IN ('cash_receipt', 'refund')))
BEGIN
  SELECT RAISE(ABORT, 'one currency per engagement, and a refund cannot exceed what was settled');
END;

CREATE TRIGGER commercial_artifacts_event_date BEFORE INSERT ON commercial_artifacts
WHEN NEW.kind IN ('invoice', 'cash_receipt', 'refund') AND NEW.occurred_on IS NULL
BEGIN
  SELECT RAISE(ABORT, 'an invoice, payment or refund states the date its event happened');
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
  decision TEXT NOT NULL CHECK (decision IN ('accepted', 'revised', 'rejected', 'inconclusive')),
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
  -- schema 36: the observer and the study time as typed columns; evidence links are
  -- rows of protocol_assessment_evidence. practice_typed = 0 marks an assessment
  -- finalized before schema 36, whose practice record lives in answers `__practice`.
  observer TEXT,
  started_at TEXT,
  active_ms INTEGER NOT NULL DEFAULT 0 CHECK (active_ms >= 0),
  practice_typed INTEGER NOT NULL DEFAULT 0 CHECK (practice_typed IN (0, 1)),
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

-- W3b / value ledger and offers. The cash side of a buyer engagement stays in
-- commercial_artifacts (an invoice is not cash, a receipt is, a refund is its own
-- row); this adds the rest of the bridge: the external costs paid against the
-- engagement (each cites a source version), the operator's imputed labour (always
-- an assumption, its amount derived from minutes and a rate), and the buyer
-- experiments and offers of the business model. Money is whole minor units held
-- as digit text. A total is never stored: the ledger is read from these rows, and
-- a correction is a new row that names the one it corrects.

CREATE TABLE ledger_entries (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  engagement_id TEXT NOT NULL,
  entry_kind TEXT NOT NULL CHECK (entry_kind IN ('external_cost', 'imputed_labor')),
  category TEXT NOT NULL CHECK (length(trim(category)) > 0),
  amount_minor TEXT NOT NULL CHECK (
    length(amount_minor) BETWEEN 1 AND 15 AND amount_minor NOT GLOB '*[^0-9]*'
    AND (amount_minor = '0' OR amount_minor NOT GLOB '0*')),
  currency TEXT NOT NULL CHECK (length(currency) = 3 AND currency NOT GLOB '*[^A-Z]*'),
  incurred_on TEXT,
  evidence_source_id TEXT,
  labor_minutes INTEGER CHECK (labor_minutes IS NULL OR labor_minutes BETWEEN 0 AND 9999999),
  labor_rate_minor_per_hour INTEGER CHECK (
    labor_rate_minor_per_hour IS NULL OR labor_rate_minor_per_hour BETWEEN 0 AND 999999999),
  assumption_note TEXT,
  paid_costs_include_labor INTEGER CHECK (paid_costs_include_labor IS NULL OR paid_costs_include_labor = 0),
  supersedes_id TEXT,
  correction_reason TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, engagement_id) REFERENCES commercial_artifacts(blueprint_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, evidence_source_id) REFERENCES sources(blueprint_id, id),
  FOREIGN KEY (blueprint_id, supersedes_id) REFERENCES ledger_entries(blueprint_id, id),
  CHECK (entry_kind <> 'external_cost' OR (
    labor_minutes IS NULL AND labor_rate_minor_per_hour IS NULL
    AND assumption_note IS NULL AND paid_costs_include_labor IS NULL
    AND (evidence_source_id IS NOT NULL OR (amount_minor = '0' AND supersedes_id IS NOT NULL)))),
  CHECK (entry_kind <> 'imputed_labor' OR (
    labor_minutes IS NOT NULL AND labor_rate_minor_per_hour IS NOT NULL
    AND length(trim(COALESCE(assumption_note, ''))) > 0
    AND paid_costs_include_labor = 0
    AND CAST(amount_minor AS INTEGER) = (labor_minutes * labor_rate_minor_per_hour + 30) / 60)),
  CHECK (supersedes_id IS NOT NULL OR amount_minor <> '0'),
  CHECK ((supersedes_id IS NULL AND correction_reason IS NULL)
    OR (supersedes_id IS NOT NULL AND supersedes_id <> id
        AND length(trim(COALESCE(correction_reason, ''))) > 0))
) STRICT;

CREATE INDEX ledger_entries_by_engagement ON ledger_entries(engagement_id, created_at);
CREATE UNIQUE INDEX ledger_entries_one_successor
  ON ledger_entries(supersedes_id) WHERE supersedes_id IS NOT NULL;
-- One imputed-labour assumption per engagement; a changed one corrects it, so the
-- same hours can never be subtracted twice.
CREATE UNIQUE INDEX ledger_entries_one_labor
  ON ledger_entries(engagement_id) WHERE entry_kind = 'imputed_labor' AND supersedes_id IS NULL;

CREATE TRIGGER ledger_entries_engagement BEFORE INSERT ON ledger_entries
WHEN NOT EXISTS (
  SELECT 1 FROM commercial_artifacts h
  WHERE h.id = NEW.engagement_id AND h.blueprint_id = NEW.blueprint_id
    AND h.seq = 1 AND h.track = 'buyer')
BEGIN
  SELECT RAISE(ABORT, 'a ledger entry belongs to a buyer engagement of this notebook');
END;

-- Entries and payments of one engagement share one currency.
CREATE TRIGGER ledger_entries_currency BEFORE INSERT ON ledger_entries
WHEN EXISTS (
    SELECT 1 FROM commercial_artifacts e
    WHERE e.engagement_id = NEW.engagement_id AND e.currency IS NOT NULL AND e.currency <> NEW.currency)
  OR EXISTS (
    SELECT 1 FROM ledger_entries l
    WHERE l.engagement_id = NEW.engagement_id AND l.currency <> NEW.currency)
BEGIN
  SELECT RAISE(ABORT, 'ledger entries and payments of an engagement share one currency');
END;

CREATE TRIGGER commercial_artifacts_ledger_currency BEFORE INSERT ON commercial_artifacts
WHEN NEW.currency IS NOT NULL AND EXISTS (
  SELECT 1 FROM ledger_entries l
  WHERE l.engagement_id = NEW.engagement_id AND l.currency <> NEW.currency)
BEGIN
  SELECT RAISE(ABORT, 'ledger entries and payments of an engagement share one currency');
END;

-- A correction names an earlier entry of the same engagement and kind.
CREATE TRIGGER ledger_entries_supersede BEFORE INSERT ON ledger_entries
WHEN NEW.supersedes_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM ledger_entries p
  WHERE p.id = NEW.supersedes_id AND p.engagement_id = NEW.engagement_id
    AND p.entry_kind = NEW.entry_kind)
BEGIN
  SELECT RAISE(ABORT, 'a ledger correction names an earlier entry of the same engagement and kind');
END;

CREATE TRIGGER ledger_entries_no_update BEFORE UPDATE ON ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'a ledger entry is append-only; record a correction that names it');
END;

CREATE TRIGGER ledger_entries_no_delete BEFORE DELETE ON ledger_entries
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a ledger entry is append-only; record a correction that names it');
END;

-- ------------------------------------------------------- buyer experiments, offers
-- One experiment per payer and paid unit. An offer that changes either opens a
-- separate experiment and says what it departed from; offers are compared only
-- inside one. A quoted fee is a proposal and never a collection.
CREATE TABLE buyer_experiments (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  payer TEXT NOT NULL CHECK (length(trim(payer)) > 0),
  paid_unit TEXT NOT NULL CHECK (length(trim(paid_unit)) > 0),
  payer_key TEXT NOT NULL CHECK (length(payer_key) > 0),
  paid_unit_key TEXT NOT NULL CHECK (length(paid_unit_key) > 0),
  opened_reason TEXT NOT NULL CHECK (opened_reason IN (
    'first', 'payer_changed', 'paid_unit_changed', 'payer_and_paid_unit_changed')),
  prior_experiment_id TEXT,
  opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  UNIQUE (blueprint_id, payer_key, paid_unit_key),
  FOREIGN KEY (blueprint_id, prior_experiment_id) REFERENCES buyer_experiments(blueprint_id, id),
  CHECK ((opened_reason = 'first') = (prior_experiment_id IS NULL))
) STRICT;

CREATE TRIGGER buyer_experiments_no_update BEFORE UPDATE ON buyer_experiments
BEGIN
  SELECT RAISE(ABORT, 'a buyer experiment is append-only; a changed payer opens another');
END;

CREATE TRIGGER buyer_experiments_no_delete BEFORE DELETE ON buyer_experiments
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a buyer experiment is append-only; a changed payer opens another');
END;

CREATE TABLE offer_records (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  experiment_id TEXT NOT NULL,
  shape TEXT NOT NULL CHECK (shape IN ('diagnostic', 'workflow_fix', 'recurring')),
  payer TEXT NOT NULL CHECK (length(trim(payer)) >= 2),
  paid_unit TEXT NOT NULL CHECK (length(trim(paid_unit)) >= 12),
  buyer_alternative TEXT NOT NULL CHECK (length(trim(buyer_alternative)) >= 12),
  switching_cost TEXT NOT NULL CHECK (length(trim(switching_cost)) >= 12),
  purchase_authority TEXT NOT NULL CHECK (length(trim(purchase_authority)) >= 12),
  quoted_scope TEXT NOT NULL CHECK (length(trim(quoted_scope)) >= 12),
  kill_question TEXT NOT NULL CHECK (length(trim(kill_question)) >= 12),
  fee_minor TEXT CHECK (
    fee_minor IS NULL
    OR (length(fee_minor) BETWEEN 1 AND 15 AND fee_minor NOT GLOB '*[^0-9]*'
        AND (fee_minor = '0' OR fee_minor NOT GLOB '0*'))),
  currency TEXT CHECK (currency IS NULL OR (length(currency) = 3 AND currency NOT GLOB '*[^A-Z]*')),
  engagement_id TEXT,
  supersedes_id TEXT,
  correction_reason TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, experiment_id) REFERENCES buyer_experiments(blueprint_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, engagement_id) REFERENCES commercial_artifacts(blueprint_id, id),
  FOREIGN KEY (blueprint_id, supersedes_id) REFERENCES offer_records(blueprint_id, id),
  CHECK ((fee_minor IS NULL) = (currency IS NULL)),
  CHECK ((supersedes_id IS NULL AND correction_reason IS NULL)
    OR (supersedes_id IS NOT NULL AND supersedes_id <> id
        AND length(trim(COALESCE(correction_reason, ''))) > 0))
) STRICT;

CREATE INDEX offer_records_by_experiment ON offer_records(experiment_id, created_at);
CREATE UNIQUE INDEX offer_records_one_successor
  ON offer_records(supersedes_id) WHERE supersedes_id IS NOT NULL;

CREATE TRIGGER offer_records_engagement BEFORE INSERT ON offer_records
WHEN NEW.engagement_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM commercial_artifacts h
  WHERE h.id = NEW.engagement_id AND h.blueprint_id = NEW.blueprint_id
    AND h.seq = 1 AND h.track = 'buyer')
BEGIN
  SELECT RAISE(ABORT, 'an offer links a buyer engagement of this notebook');
END;

CREATE TRIGGER offer_records_no_update BEFORE UPDATE ON offer_records
BEGIN
  SELECT RAISE(ABORT, 'an offer record is append-only; record a correction that names it');
END;

CREATE TRIGGER offer_records_no_delete BEFORE DELETE ON offer_records
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'an offer record is append-only; record a correction that names it');
END;

-- ------------------------------------------------------------------ withdrawals
-- A withdrawal is the one authority for "this item no longer leaves the app".
-- The row names what it withdraws and why; it is never edited or deleted. A
-- reinstatement is another row that names the withdrawal it lifts. The current
-- state of a subject is its newest row.
CREATE TABLE withdrawals (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN (
    'source', 'field_log', 'claim', 'field', 'calculation', 'document', 'selection',
    'outcome_pattern')),
  subject_id TEXT NOT NULL CHECK (length(trim(subject_id)) > 0),
  action TEXT NOT NULL CHECK (action IN ('withdraw', 'reinstate')),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  actor TEXT NOT NULL CHECK (length(trim(actor)) > 0),
  -- The scope a source or observation had when it was withdrawn.
  prior_scope TEXT CHECK (prior_scope IS NULL OR prior_scope IN ('private', 'shareable')),
  -- The review this withdrawal overrides, when the drawer was opened from one.
  review_event_id TEXT,
  -- A reinstatement names the withdrawal it lifts.
  supersedes_withdrawal_id TEXT,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, review_event_id) REFERENCES review_events(blueprint_id, id),
  FOREIGN KEY (blueprint_id, supersedes_withdrawal_id) REFERENCES withdrawals(blueprint_id, id),
  CHECK ((action = 'reinstate') = (supersedes_withdrawal_id IS NOT NULL)),
  CHECK (supersedes_withdrawal_id IS NULL OR supersedes_withdrawal_id <> id)
) STRICT;

CREATE INDEX withdrawals_by_subject ON withdrawals(blueprint_id, subject_kind, subject_id);
CREATE UNIQUE INDEX withdrawals_one_lift
  ON withdrawals(supersedes_withdrawal_id) WHERE supersedes_withdrawal_id IS NOT NULL;

-- The subject exists in this blueprint.
CREATE TRIGGER withdrawals_ownership BEFORE INSERT ON withdrawals
WHEN NOT (CASE NEW.subject_kind
    WHEN 'source' THEN EXISTS (
      SELECT 1 FROM sources WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'field_log' THEN EXISTS (
      SELECT 1 FROM field_logs WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'outcome_pattern' THEN EXISTS (
      SELECT 1 FROM outcome_patterns WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'claim' THEN EXISTS (
      SELECT 1 FROM branches b, json_each(b.graph_json, '$.nodes') n
      WHERE b.blueprint_id = NEW.blueprint_id
        AND json_extract(n.value, '$.id') = NEW.subject_id
        AND json_extract(n.value, '$.data.family') = 'evidence')
    ELSE EXISTS (
      SELECT 1 FROM claim_dependencies
      WHERE blueprint_id = NEW.blueprint_id AND child_kind = NEW.subject_kind
        AND child_id = NEW.subject_id)
    END)
BEGIN
  SELECT RAISE(ABORT, 'a withdrawal names an item of this blueprint');
END;

-- The two moves alternate: a withdraw is allowed when the subject stands, a
-- reinstate only when its newest row is the withdraw it names.
CREATE TRIGGER withdrawals_sequence BEFORE INSERT ON withdrawals
WHEN (NEW.action = 'withdraw' AND COALESCE((
    SELECT w.action FROM withdrawals w
    WHERE w.blueprint_id = NEW.blueprint_id AND w.subject_kind = NEW.subject_kind
      AND w.subject_id = NEW.subject_id
    ORDER BY w.rowid DESC LIMIT 1), 'reinstate') = 'withdraw')
  OR (NEW.action = 'reinstate' AND NOT EXISTS (
    SELECT 1 FROM withdrawals w
    WHERE w.id = NEW.supersedes_withdrawal_id AND w.blueprint_id = NEW.blueprint_id
      AND w.action = 'withdraw' AND w.subject_kind = NEW.subject_kind
      AND w.subject_id = NEW.subject_id
      AND w.rowid = (
        SELECT MAX(x.rowid) FROM withdrawals x
        WHERE x.blueprint_id = w.blueprint_id AND x.subject_kind = w.subject_kind
          AND x.subject_id = w.subject_id)))
BEGIN
  SELECT RAISE(ABORT, 'a withdrawal alternates with its reinstatement');
END;

CREATE TRIGGER withdrawals_no_update BEFORE UPDATE ON withdrawals
BEGIN
  SELECT RAISE(ABORT, 'a withdrawal is append-only; record a reinstatement that names it');
END;

CREATE TRIGGER withdrawals_no_delete BEFORE DELETE ON withdrawals
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a withdrawal is append-only; record a reinstatement that names it');
END;

-- --------------------------------------------------------------------- rivals
-- "Record rival" in the review drawer: a competing explanation for an item and
-- the observation that would tell the two apart. Appended, never edited.
CREATE TABLE rival_records (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN (
    'claim', 'source', 'field_log', 'trial_measurement', 'trial_observation',
    'commercial_artifact')),
  subject_id TEXT NOT NULL CHECK (length(trim(subject_id)) > 0),
  rival TEXT NOT NULL CHECK (length(trim(rival)) > 0),
  distinguishing_observation TEXT NOT NULL CHECK (length(trim(distinguishing_observation)) > 0),
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id)
) STRICT;

CREATE INDEX rival_records_by_subject ON rival_records(blueprint_id, subject_kind, subject_id);

CREATE TRIGGER rival_records_ownership BEFORE INSERT ON rival_records
WHEN NOT (CASE NEW.subject_kind
    WHEN 'source' THEN EXISTS (
      SELECT 1 FROM sources WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'field_log' THEN EXISTS (
      SELECT 1 FROM field_logs WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'trial_measurement' THEN EXISTS (
      SELECT 1 FROM trial_measurements WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'trial_observation' THEN EXISTS (
      SELECT 1 FROM trial_observations o JOIN trials t ON t.id = o.trial_id
      WHERE o.id = NEW.subject_id AND t.blueprint_id = NEW.blueprint_id)
    WHEN 'commercial_artifact' THEN EXISTS (
      SELECT 1 FROM commercial_artifacts WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'claim' THEN EXISTS (
      SELECT 1 FROM branches b, json_each(b.graph_json, '$.nodes') n
      WHERE b.blueprint_id = NEW.blueprint_id
        AND json_extract(n.value, '$.id') = NEW.subject_id
        AND json_extract(n.value, '$.data.family') = 'evidence')
    ELSE 0 END)
BEGIN
  SELECT RAISE(ABORT, 'a rival names an item of this blueprint');
END;

CREATE TRIGGER rival_records_no_update BEFORE UPDATE ON rival_records
BEGIN
  SELECT RAISE(ABORT, 'a rival record is append-only');
END;

CREATE TRIGGER rival_records_no_delete BEFORE DELETE ON rival_records
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a rival record is append-only');
END;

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
  -- W9 (schema 38): clock time of the session and, where named, confidence / produced artifact.
  started_clock TEXT CHECK (started_clock IS NULL OR (length(started_clock) = 5 AND started_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(started_clock, 1, 2) < '24')),
  ended_clock TEXT CHECK (ended_clock IS NULL OR (length(ended_clock) = 5 AND ended_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(ended_clock, 1, 2) < '24')),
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
  -- W9 (schema 38): clock time of the session and, where named, confidence / produced artifact.
  started_clock TEXT CHECK (started_clock IS NULL OR (length(started_clock) = 5 AND started_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(started_clock, 1, 2) < '24')),
  ended_clock TEXT CHECK (ended_clock IS NULL OR (length(ended_clock) = 5 AND ended_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(ended_clock, 1, 2) < '24')),
  learner_confidence INTEGER CHECK (learner_confidence IS NULL OR learner_confidence BETWEEN 0 AND 100),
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
  -- W9 (schema 38): clock time of the session and, where named, confidence / produced artifact.
  started_clock TEXT CHECK (started_clock IS NULL OR (length(started_clock) = 5 AND started_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(started_clock, 1, 2) < '24')),
  ended_clock TEXT CHECK (ended_clock IS NULL OR (length(ended_clock) = 5 AND ended_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(ended_clock, 1, 2) < '24')),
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
  -- W9 (schema 38): clock time of the session and, where named, confidence / produced artifact.
  started_clock TEXT CHECK (started_clock IS NULL OR (length(started_clock) = 5 AND started_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(started_clock, 1, 2) < '24')),
  ended_clock TEXT CHECK (ended_clock IS NULL OR (length(ended_clock) = 5 AND ended_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(ended_clock, 1, 2) < '24')),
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
  -- W9 (schema 38): clock time of the session and, where named, confidence / produced artifact.
  started_clock TEXT CHECK (started_clock IS NULL OR (length(started_clock) = 5 AND started_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(started_clock, 1, 2) < '24')),
  ended_clock TEXT CHECK (ended_clock IS NULL OR (length(ended_clock) = 5 AND ended_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(ended_clock, 1, 2) < '24')),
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
  -- W9 (schema 38): clock time of the session and, where named, confidence / produced artifact.
  started_clock TEXT CHECK (started_clock IS NULL OR (length(started_clock) = 5 AND started_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(started_clock, 1, 2) < '24')),
  ended_clock TEXT CHECK (ended_clock IS NULL OR (length(ended_clock) = 5 AND ended_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(ended_clock, 1, 2) < '24')),
  artifact_ref TEXT CHECK (artifact_ref IS NULL OR (length(trim(artifact_ref)) > 0 AND length(artifact_ref) <= 300)),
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

-- W4b.1 / UX-01 (schema 33): the durable investigation intent, one row per
-- blueprint and shared by every branch. A legacy board has no row and returns
-- null; the server never invents one.
CREATE TABLE investigation_intents (
  blueprint_id TEXT PRIMARY KEY REFERENCES blueprints(id) ON DELETE CASCADE,
  path TEXT NOT NULL CHECK (path IN ('role', 'workflow', 'offer')),
  -- The server bounds these (500, 120 and 300 characters). They stay plain TEXT
  -- so a reader never has to guess which prefix survived a truncation.
  decision TEXT NOT NULL,
  decision_owner TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(evidence_json) AND json_type(evidence_json) = 'array'
    AND json_array_length(evidence_json) <= 8),
  day_end_artifact TEXT NOT NULL,
  start_mode TEXT NOT NULL CHECK (start_mode IN ('sample', 'private', 'blank')),
  pack_id TEXT,
  source_id TEXT REFERENCES sources(id) ON DELETE SET NULL,
  rev INTEGER NOT NULL DEFAULT 0 CHECK (rev >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  seen_branch_id TEXT,
  seen_rev INTEGER,
  seen_run_id TEXT,
  seen_at TEXT
) STRICT;

-- A source on the intent is one of this blueprint's sources. The store checks
-- this inside the write transaction; the triggers keep the rule true for a raw
-- writer too, without a composite key that ON DELETE SET NULL cannot use.
CREATE TRIGGER investigation_intents_source_owned BEFORE INSERT ON investigation_intents
WHEN NEW.source_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM sources WHERE id = NEW.source_id AND blueprint_id = NEW.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'an investigation intent names a source of its own blueprint');
END;

CREATE TRIGGER investigation_intents_source_owned_update
BEFORE UPDATE OF source_id ON investigation_intents
WHEN NEW.source_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM sources WHERE id = NEW.source_id AND blueprint_id = NEW.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'an investigation intent names a source of its own blueprint');
END;

-- W6b / M5.2 / D-41 (schema 34): the durable failure-seeking loop.
--
-- A run is frozen against ONE baseline: the snapshot and digest recorded here are
-- what every round replayed against, never the branch's live graph. The baseline
-- identity (baseline_run_id) is the caller's name for that frozen run; the digest
-- is computed by the server from the stored bytes, so a caller cannot claim one.
--
-- loop_proposals is the settlement ledger. A proposal is charged at most once:
-- the charged column moves 0 -> 1 exactly once (the trigger refuses the reverse),
-- a settled row is never rewritten into a different verdict, and the semantic
-- fingerprint is unique inside a run, so a duplicate candidate cannot be replayed.
CREATE TABLE loop_runs (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  -- The caller's name for the frozen baseline it ran against (a decision run id,
  -- a branch@revision, or a run token); the digest, not this string, is identity.
  baseline_run_id TEXT NOT NULL CHECK (length(trim(baseline_run_id)) > 0),
  baseline_digest TEXT NOT NULL CHECK (
    length(baseline_digest) = 64 AND baseline_digest NOT GLOB '*[^a-f0-9]*'),
  -- The frozen baseline itself: nodes, edges, case set and engine version as they
  -- were when the run started. A later save of the branch does not touch it.
  baseline_json TEXT NOT NULL CHECK (
    json_valid(baseline_json) AND json_type(baseline_json) = 'object'),
  objective TEXT NOT NULL CHECK (length(trim(objective)) > 0),
  -- The loop's own policy (what counts as a hard failure, a domination and a
  -- stop). A run is only comparable with a run under the same policy version.
  policy_version TEXT NOT NULL CHECK (length(trim(policy_version)) > 0),
  max_proposals INTEGER NOT NULL CHECK (max_proposals BETWEEN 1 AND 100),
  max_rounds INTEGER NOT NULL CHECK (max_rounds BETWEEN 1 AND 100),
  budget_json TEXT NOT NULL CHECK (
    json_valid(budget_json) AND json_type(budget_json) = 'object'),
  status TEXT NOT NULL CHECK (status IN (
    'running','paused','stopped','done','no_acceptable_redesign')),
  -- The highest round that has been settled; a run starts at 0 and every advance
  -- names the round it writes.
  rounds INTEGER NOT NULL DEFAULT 0 CHECK (rounds >= 0),
  -- The proposal the current revised candidate answers (set by the latest round).
  parent_proposal_id TEXT,
  -- The semantic identity of the latest round: the same candidates in another
  -- order are the same round, and the fingerprint is what a duplicate is measured
  -- against before anything is replayed.
  semantic_fingerprint TEXT NOT NULL CHECK (length(trim(semantic_fingerprint)) > 0),
  counterexamples_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(counterexamples_json) AND json_type(counterexamples_json) = 'array'),
  new_costs_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(new_costs_json) AND json_type(new_costs_json) = 'array'),
  unresolved_evidence_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(unresolved_evidence_json) AND json_type(unresolved_evidence_json) = 'array'),
  stopping_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  -- A loop runs inside one notebook branch. nodelete cascade: a deleted branch
  -- takes its runs with it, as every other branch-scoped record does.
  FOREIGN KEY (blueprint_id, branch_id) REFERENCES branches(blueprint_id, id)
    ON DELETE CASCADE
) STRICT;

CREATE INDEX loop_runs_by_blueprint ON loop_runs(blueprint_id, created_at);

-- One settled candidate. round is the round it was proposed in; parent_proposal_id
-- is the earlier proposal it revises, and addresses names the failure it answers —
-- a revision without a failure to answer is not a revision.
CREATE TABLE loop_proposals (
  -- The proposal id is the loop's own name for a candidate and is deterministic,
  -- so it is only unique INSIDE a run. The run scopes the primary key.
  id TEXT NOT NULL,
  loop_run_id TEXT NOT NULL REFERENCES loop_runs(id) ON DELETE CASCADE,
  round INTEGER NOT NULL CHECK (round BETWEEN 1 AND 100),
  parent_proposal_id TEXT,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  semantic_fingerprint TEXT NOT NULL CHECK (length(trim(semantic_fingerprint)) > 0),
  addresses TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'pending','accepted','rejected','dominated','unresolved',
    'blocked_pending_evidence')),
  reason TEXT NOT NULL DEFAULT '',
  hard_failure TEXT,
  blocked_on_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(blocked_on_json) AND json_type(blocked_on_json) = 'array'),
  counterexamples_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(counterexamples_json) AND json_type(counterexamples_json) = 'array'),
  new_costs_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(new_costs_json) AND json_type(new_costs_json) = 'array'),
  metrics_json TEXT CHECK (metrics_json IS NULL OR json_valid(metrics_json)),
  -- The replay this settlement charged, in minutes of the run's budget. Zero when
  -- the candidate was blocked, inapplicable or never replayed.
  cost_minutes REAL NOT NULL DEFAULT 0 CHECK (cost_minutes >= 0),
  charged INTEGER NOT NULL DEFAULT 0 CHECK (charged IN (0, 1)),
  settled_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (loop_run_id, id),
  -- A duplicate candidate is one row: proposing it again cannot replay it.
  UNIQUE (loop_run_id, semantic_fingerprint),
  CHECK (parent_proposal_id IS NULL OR parent_proposal_id <> id),
  -- Both or neither: a revision names the failure it answers.
  CHECK ((parent_proposal_id IS NULL) = (addresses IS NULL)),
  FOREIGN KEY (loop_run_id, parent_proposal_id)
    REFERENCES loop_proposals(loop_run_id, id) DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE INDEX loop_proposals_by_run ON loop_proposals(loop_run_id, round);

-- The frozen baseline is the run's identity: its digest, its slot and its
-- objective never move. Identifier and policy columns are immutable too, so a run
-- cannot be repointed at another notebook after the fact.
CREATE TRIGGER loop_runs_frozen_identity
BEFORE UPDATE OF id, blueprint_id, branch_id, baseline_run_id, baseline_digest,
  baseline_json, objective, policy_version, max_proposals, max_rounds, budget_json,
  created_at ON loop_runs
WHEN NEW.id IS NOT OLD.id
  OR NEW.blueprint_id IS NOT OLD.blueprint_id
  OR NEW.branch_id IS NOT OLD.branch_id
  OR NEW.baseline_run_id IS NOT OLD.baseline_run_id
  OR NEW.baseline_digest IS NOT OLD.baseline_digest
  OR NEW.baseline_json IS NOT OLD.baseline_json
  OR NEW.objective IS NOT OLD.objective
  OR NEW.policy_version IS NOT OLD.policy_version
  OR NEW.max_proposals IS NOT OLD.max_proposals
  OR NEW.max_rounds IS NOT OLD.max_rounds
  OR NEW.budget_json IS NOT OLD.budget_json
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'a loop run replays against the baseline it recorded');
END;

-- A stopped or finished run is not restarted: it is a record, not a draft.
CREATE TRIGGER loop_runs_terminal_status
BEFORE UPDATE OF status ON loop_runs
WHEN OLD.status IN ('stopped','done','no_acceptable_redesign') AND NEW.status = 'running'
BEGIN
  SELECT RAISE(ABORT, 'a finished loop run is not restarted; create a new run');
END;

-- A settled replay is never uncharged and never rewritten to another verdict.
CREATE TRIGGER loop_proposals_settled_once
BEFORE UPDATE ON loop_proposals
WHEN OLD.charged = 1
  AND (NEW.charged = 0 OR NEW.status = 'pending' OR NEW.status <> OLD.status)
BEGIN
  SELECT RAISE(ABORT, 'a settled proposal is not replayed or re-decided');
END;

CREATE TRIGGER loop_proposals_no_delete BEFORE DELETE ON loop_proposals
WHEN EXISTS (SELECT 1 FROM loop_runs WHERE id = OLD.loop_run_id)
BEGIN
  SELECT RAISE(ABORT, 'a loop run keeps its settlement history');
END;

CREATE TRIGGER loop_proposals_round_matches_run BEFORE INSERT ON loop_proposals
WHEN NEW.round > (SELECT max_rounds FROM loop_runs WHERE id = NEW.loop_run_id)
BEGIN
  SELECT RAISE(ABORT, 'a proposal round stays inside the run''s maximum rounds');
END;

-- W6c / D-72 (schema 35): one dated friction record and the information it bought.
--
-- The record is written as an observation, not a complaint: the actor, the case,
-- the task, the consequence and who paid are all named, the observation type is
-- one of four honest states, and the rival explanation stays standing. Permission
-- is a stored column, so a record cannot be invented without a named permitter.
--
-- The information purchase is stored as JSON because it is a read-once receipt:
-- its question, answerer, evidence cost, candidate answers with their stated
-- priors and the next action. The ranking and the three alternatives are derived
-- from these two facts, never stored as a second copy that could drift.
CREATE TABLE friction_records (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  actor TEXT NOT NULL CHECK (length(trim(actor)) > 0),
  case_ref TEXT NOT NULL CHECK (length(trim(case_ref)) > 0),
  task TEXT NOT NULL CHECK (length(trim(task)) > 0),
  consequence TEXT NOT NULL CHECK (length(trim(consequence)) > 0),
  paid_by TEXT NOT NULL CHECK (length(trim(paid_by)) > 0),
  source_version TEXT NOT NULL CHECK (length(trim(source_version)) > 0),
  -- An ISO date or timestamp, as friction.FrictionRecord validates in Python.
  observed_on TEXT NOT NULL CHECK (
    length(observed_on) >= 10
    AND observed_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'),
  observation_type TEXT NOT NULL CHECK (
    observation_type IN ('observed','reported','assumed','measured')),
  rival TEXT NOT NULL CHECK (length(trim(rival)) > 0),
  -- D-72: the observation is only recorded with the permission of a named person.
  permitted_by TEXT NOT NULL CHECK (length(trim(permitted_by)) > 0),
  purchases_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(purchases_json) AND json_type(purchases_json) = 'array'),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- Schema 37: where the cost lands, an observed denominator, and the buyer or incident
  -- repeated mentions link to. All optional; rows before schema 37 keep NULL.
  cost_category TEXT CHECK (
    cost_category IS NULL OR cost_category IN (
      'avoidable_rework', 'waiting', 'unserved_demand', 'compliance_hold',
      'discretionary_preference')),
  observed_numerator INTEGER CHECK (observed_numerator IS NULL OR observed_numerator >= 0),
  observed_denominator INTEGER CHECK (observed_denominator IS NULL OR observed_denominator >= 1),
  observed_period TEXT CHECK (observed_period IS NULL OR length(trim(observed_period)) > 0),
  incident_ref TEXT CHECK (incident_ref IS NULL OR length(trim(incident_ref)) > 0),
  incident_kind TEXT CHECK (incident_kind IS NULL OR incident_kind IN ('buyer', 'incident')),
  UNIQUE (blueprint_id, id)
) STRICT;

CREATE INDEX friction_records_by_blueprint ON friction_records(blueprint_id, created_at);

CREATE TRIGGER friction_records_denominator BEFORE INSERT ON friction_records
WHEN (NEW.observed_numerator IS NULL) <> (NEW.observed_denominator IS NULL)
  OR (NEW.observed_numerator IS NULL) <> (NEW.observed_period IS NULL)
  OR (NEW.observed_numerator > NEW.observed_denominator)
BEGIN
  SELECT RAISE(ABORT, 'an observed denominator names numerator, denominator and period together, and the numerator cannot exceed it');
END;

-- Schema 36 / UX-09: the sources an assessment rests on. A link names a source
-- row of the same notebook (the composite foreign key), pins its version and keeps
-- the title it had. The draft's links are replaced on each save; the finalized
-- assessment's links are append-only.
CREATE TABLE protocol_draft_evidence (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL,
  protocol_session_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_version INTEGER NOT NULL CHECK (source_version >= 1),
  source_title TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  UNIQUE (protocol_session_id, source_id),
  FOREIGN KEY (blueprint_id, protocol_session_id) REFERENCES protocol_sessions(blueprint_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, source_id) REFERENCES sources(blueprint_id, id)
) STRICT;

CREATE TABLE protocol_assessment_evidence (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL,
  protocol_assessment_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_version INTEGER NOT NULL CHECK (source_version >= 1),
  source_title TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  UNIQUE (protocol_assessment_id, source_id),
  FOREIGN KEY (blueprint_id, protocol_assessment_id) REFERENCES protocol_assessments(blueprint_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, source_id) REFERENCES sources(blueprint_id, id)
) STRICT;

CREATE TRIGGER protocol_assessment_evidence_no_update BEFORE UPDATE ON protocol_assessment_evidence
BEGIN
  SELECT RAISE(ABORT, 'the evidence of a protocol assessment is append-only');
END;

CREATE TRIGGER protocol_assessment_evidence_no_delete BEFORE DELETE ON protocol_assessment_evidence
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'the evidence of a protocol assessment is append-only');
END;

-- Studio metadata deliberately excludes graph bytes and private excerpt text.
-- The source store remains the one owner of excerpts and their permissions.
CREATE TABLE studio_imports (
  blueprint_id TEXT PRIMARY KEY REFERENCES blueprints(id) ON DELETE CASCADE,
  metadata_json TEXT NOT NULL CHECK (json_valid(metadata_json)
    AND json_type(metadata_json) = 'object' AND json_extract(metadata_json, '$.version') IS 1),
  fingerprints_json TEXT NOT NULL CHECK (json_valid(fingerprints_json) AND json_type(fingerprints_json) = 'object'),
  has_observations INTEGER NOT NULL CHECK (has_observations IN (0, 1))
) STRICT;

-- Older inspectors generated CASE-S1 / CASE-E1 / CASE-U1 lists on mode
-- selection. Preserve the saved file, but do not freeze that exact unsourced
-- seed. Older explicitly ordered cohorts otherwise retain protection. New
-- manual cohorts require evidence or explicit confirmation, never an ID guess.
CREATE TABLE studio_legacy_observations (
  blueprint_id TEXT PRIMARY KEY REFERENCES blueprints(id) ON DELETE CASCADE
) STRICT;

CREATE VIEW studio_ground_truth AS
SELECT b.blueprint_id, b.id AS branch_id
FROM branches b
WHERE b.parent_id IS NULL AND (
  EXISTS (SELECT 1 FROM studio_imports s WHERE s.blueprint_id=b.blueprint_id AND s.has_observations=1)
  OR EXISTS (SELECT 1 FROM imports i WHERE i.blueprint_id=b.blueprint_id AND i.status='committed' AND i.rows_imported>0)
  OR EXISTS (SELECT 1 FROM studio_legacy_observations l WHERE l.blueprint_id=b.blueprint_id)
  OR (instr(b.graph_json, '"observedCases"')>0 AND EXISTS (
    SELECT 1 FROM json_each(b.graph_json, '$.nodes') n
    WHERE n.type='object' AND json_extract(n.value, '$.data.family')='decision'
      AND json_extract(n.value, '$.data.order')='observed'
      AND json_array_length(n.value, '$.data.observedCases')>0 AND (
        json_extract(n.value, '$.data.provenance.observedCases')='observed'
        OR (json_extract(n.value, '$.data.provenance.observedCases') IS NULL AND EXISTS (
          SELECT 1 FROM json_each(n.value, '$.data.observedCases') c
          WHERE c.type='object' AND length(trim(json_extract(c.value, '$.source')))>0
        ))
      )
  ))
);

CREATE TRIGGER studio_ground_truth_guard BEFORE UPDATE OF graph_json ON branches
WHEN OLD.parent_id IS NULL AND EXISTS (SELECT 1 FROM studio_ground_truth WHERE branch_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'ground truth is immutable: fork a variant before editing');
END;

-- A local, immutable recipe for replay against exactly one saved revision.
-- Never snapshot the board, source material, case rows or a claimed verdict.
CREATE TABLE probe_pins (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  base_rev INTEGER NOT NULL CHECK (base_rev >= 0),
  version INTEGER NOT NULL CHECK (version = 1),
  engine_version TEXT NOT NULL CHECK (engine_version IN ('serial-week/1', 'routed-week/1')),
  library_version TEXT NOT NULL CHECK (library_version = 'stress-library/3'),
  faults_json TEXT NOT NULL CHECK (
    json_valid(faults_json) AND json_type(faults_json) IS 'array'
    AND json_array_length(faults_json) BETWEEN 1 AND 3 AND length(faults_json) <= 1024
  ),
  result_digest TEXT NOT NULL CHECK (length(result_digest) = 16 AND result_digest NOT GLOB '*[^a-f0-9]*'),
  UNIQUE (branch_id, base_rev, faults_json),
  FOREIGN KEY (blueprint_id, branch_id) REFERENCES branches(blueprint_id, id)
) STRICT;

CREATE TRIGGER probe_pin_revision_guard BEFORE INSERT ON probe_pins
WHEN NOT EXISTS (
  SELECT 1 FROM branches WHERE id=NEW.branch_id AND blueprint_id=NEW.blueprint_id AND rev=NEW.base_rev
) OR (SELECT count(*) FROM probe_pins WHERE branch_id=NEW.branch_id AND base_rev=NEW.base_rev)>=32
BEGIN
  SELECT RAISE(ABORT, 'pin needs current revision and an available slot');
END;

CREATE TRIGGER probe_pin_update_guard BEFORE UPDATE ON probe_pins
BEGIN
  SELECT RAISE(ABORT, 'probe recipes are immutable');
END;

-- A ghost stores the raw assumptions that were actually accepted, never an
-- outcome. Its guard stamps must be recomputed on exact current revisions.
CREATE TABLE synthesis_lineage (
  branch_id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL,
  parent_id TEXT NOT NULL,
  parent_rev INTEGER NOT NULL CHECK (parent_rev >= 0),
  child_rev INTEGER NOT NULL CHECK (child_rev=0),
  inputs_json TEXT NOT NULL CHECK (
    json_valid(inputs_json) AND json_type(inputs_json) IS 'object'
    AND json_extract(inputs_json, '$.version') IS 1 AND length(inputs_json)<=4096
  ),
  FOREIGN KEY (blueprint_id, branch_id) REFERENCES branches(blueprint_id, id),
  FOREIGN KEY (blueprint_id, parent_id) REFERENCES branches(blueprint_id, id)
) STRICT;

CREATE TRIGGER synthesis_fork_guard BEFORE INSERT ON synthesis_lineage
WHEN NOT EXISTS (
  SELECT 1 FROM branches c JOIN branches p ON p.id=c.parent_id AND p.blueprint_id=c.blueprint_id
  WHERE c.id=NEW.branch_id AND c.blueprint_id=NEW.blueprint_id AND c.rev=NEW.child_rev
    AND c.parent_id=NEW.parent_id AND c.parent_rev=NEW.parent_rev AND p.rev=NEW.parent_rev
)
BEGIN
  SELECT RAISE(ABORT, 'synthesis requires the exact newly created fork');
END;

CREATE TRIGGER synthesis_input_guard BEFORE UPDATE ON synthesis_lineage
BEGIN
  SELECT RAISE(ABORT, 'synthesis inputs describe an immutable fork');
END;

-- A material save is a CAS on a specific branch revision. Keep only its
-- opaque key and scoped digest, never a second copy of the private graph.
CREATE TABLE branch_save_commands (
  command_id TEXT PRIMARY KEY CHECK (length(command_id)=32 AND command_id NOT GLOB '*[^0-9a-f]*'),
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  base_rev INTEGER NOT NULL CHECK (base_rev>=0),
  result_rev INTEGER NOT NULL CHECK (result_rev=base_rev+1),
  request_digest TEXT NOT NULL CHECK (length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
  actor_kind TEXT NOT NULL DEFAULT 'local' CHECK (actor_kind='local'),
  policy_version TEXT NOT NULL CHECK (length(policy_version) BETWEEN 1 AND 48),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (branch_id, result_rev)
) STRICT;

CREATE TRIGGER save_command_revision BEFORE INSERT ON branch_save_commands
WHEN NOT EXISTS (SELECT 1 FROM branches WHERE id=NEW.branch_id AND rev=NEW.result_rev)
BEGIN
  SELECT RAISE(ABORT, 'save command requires its accepted revision');
END;

CREATE TRIGGER save_command_no_update BEFORE UPDATE ON branch_save_commands
BEGIN
  SELECT RAISE(ABORT, 'save commands are immutable');
END;

-- This is operational retry metadata. Existing deletion rules for a branch
-- still apply; once its parent row is gone, cascade its acknowledgements too.
CREATE TRIGGER save_command_no_delete BEFORE DELETE ON branch_save_commands
WHEN EXISTS (SELECT 1 FROM branches WHERE id=OLD.branch_id)
BEGIN
  SELECT RAISE(ABORT, 'save commands are immutable');
END;

-- One scalar recipe for a saved advanced board. No graph copy, customer
-- labels, case identifiers, source excerpts, user text or claimed verdict.
CREATE TABLE plan_probes (
  receipt TEXT PRIMARY KEY CHECK(length(receipt)=64 AND receipt NOT GLOB '*[^a-f0-9]*'),
  blueprint_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  base_rev INTEGER NOT NULL CHECK(base_rev>=0),
  scope_digest TEXT NOT NULL CHECK(length(scope_digest)=64 AND scope_digest NOT GLOB '*[^a-f0-9]*'),
  recipe_json TEXT NOT NULL CHECK(
    length(recipe_json)<=512 AND json_valid(recipe_json) AND json_type(recipe_json) IS 'object'
    AND json_extract(recipe_json,'$.version') IS 1
    AND json_extract(recipe_json,'$.base_rev') IS base_rev
    AND json_extract(recipe_json,'$.engine_version') IN ('routed-week/2','routed-week/3')
  ),
  witness_digest TEXT NOT NULL CHECK(length(witness_digest)=64 AND witness_digest NOT GLOB '*[^a-f0-9]*'),
  summary_json TEXT NOT NULL CHECK(
    length(summary_json)<=512 AND json_valid(summary_json)
    AND json_type(summary_json,'$.before') IS 'object' AND json_type(summary_json,'$.after') IS 'object'
  ),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (branch_id,base_rev,scope_digest,recipe_json),
  FOREIGN KEY (blueprint_id,branch_id) REFERENCES branches(blueprint_id,id) ON DELETE CASCADE
) STRICT;

CREATE TRIGGER plan_probe_revision BEFORE INSERT ON plan_probes
WHEN NOT EXISTS (
  SELECT 1 FROM branches AS b JOIN branches AS p ON b.parent_id=p.id AND b.blueprint_id=p.blueprint_id
  WHERE b.id=NEW.branch_id AND b.blueprint_id=NEW.blueprint_id AND b.rev=NEW.base_rev
    AND b.parent_rev=p.rev AND json_extract(b.graph_json,'$.schema_version') IN (3,4)
) OR (SELECT count(*) FROM plan_probes WHERE branch_id=NEW.branch_id AND base_rev=NEW.base_rev)>=32
BEGIN
  SELECT RAISE(ABORT, 'probe needs a current revision and a free slot');
END;

CREATE TRIGGER plan_probe_no_update BEFORE UPDATE ON plan_probes
BEGIN
  SELECT RAISE(ABORT, 'immutable plan probe');
END;

-- Explicit project deletion may cascade. Ordinary branch deletion checks history.
CREATE TRIGGER plan_probe_no_delete BEFORE DELETE ON plan_probes
WHEN EXISTS (SELECT 1 FROM branches WHERE id=OLD.branch_id)
BEGIN
  SELECT RAISE(ABORT, 'immutable plan probe');
END;

-- A recorded declaration is NOT an independent pass. The field reader must
-- re-check consent, evidence, eligibility, chronology and exact versions at
-- read time. Older grades retain their original meaning: no backfill.
CREATE TABLE field_transfer_attestations (
  id TEXT PRIMARY KEY CHECK(length(trim(id)) > 0),
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  transfer_id TEXT NOT NULL,
  first_day_id TEXT NOT NULL,
  assessment_id TEXT NOT NULL,
  assessment_digest TEXT NOT NULL CHECK(length(assessment_digest)=64 AND assessment_digest NOT GLOB '*[^a-f0-9]*'),
  assessor_key TEXT NOT NULL CHECK(length(assessor_key)=64 AND assessor_key NOT GLOB '*[^a-f0-9]*'),
  unseen INTEGER CHECK(unseen IN (0,1)),
  blind_to_method INTEGER CHECK(blind_to_method IN (0,1)),
  independent INTEGER CHECK(independent IN (0,1)),
  real_evidence INTEGER CHECK(real_evidence IN (0,1)),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(transfer_id,first_day_id,assessment_id),
  FOREIGN KEY (blueprint_id,transfer_id) REFERENCES field_transfer_attempts(blueprint_id,id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id,first_day_id) REFERENCES field_first_day(blueprint_id,id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id,assessment_id) REFERENCES protocol_assessments(blueprint_id,id) ON DELETE CASCADE
) STRICT;

-- Follow replacement chains, not just a case label: the original attempt may
-- reference an older row, but only its own latest descendants can be attested.
CREATE TRIGGER field_transfer_attestations_scope BEFORE INSERT ON field_transfer_attestations
WHEN NOT EXISTS (
  WITH RECURSIVE
    days(id) AS (
      SELECT NEW.first_day_id
      UNION SELECT d.supersedes_id FROM field_first_day d JOIN days ON d.id=days.id
        WHERE d.blueprint_id=NEW.blueprint_id AND d.supersedes_id IS NOT NULL
    ),
    grades(id) AS (
      SELECT NEW.assessment_id
      UNION SELECT a.supersedes_id FROM protocol_assessments a JOIN grades ON a.id=grades.id
        WHERE a.blueprint_id=NEW.blueprint_id AND a.supersedes_id IS NOT NULL
    )
  SELECT 1 FROM field_transfer_attempts t
    JOIN field_enrolments e ON e.id=t.enrolment_id AND e.blueprint_id=t.blueprint_id
    JOIN field_first_day d ON d.id=NEW.first_day_id AND d.blueprint_id=t.blueprint_id
    JOIN protocol_assessments a ON a.id=NEW.assessment_id AND a.blueprint_id=t.blueprint_id
  WHERE t.id=NEW.transfer_id AND t.blueprint_id=NEW.blueprint_id
    AND e.consent='granted' AND d.enrolment_id=e.id AND d.case_key<>t.transfer_case_key
    AND a.case_key=t.transfer_case_key AND a.record_digest=NEW.assessment_digest
    AND t.first_day_id IN (SELECT id FROM days) AND t.protocol_assessment_id IN (SELECT id FROM grades)
    AND NOT EXISTS (SELECT 1 FROM field_enrolment_events WHERE enrolment_id=e.id AND kind='withdrew')
    AND NOT EXISTS (SELECT 1 FROM field_transfer_attempts WHERE supersedes_id=t.id)
    AND NOT EXISTS (SELECT 1 FROM field_first_day WHERE supersedes_id=d.id)
    AND NOT EXISTS (SELECT 1 FROM protocol_assessments WHERE supersedes_id=a.id)
)
BEGIN
  SELECT RAISE(ABORT, 'transfer attestation requires current linked records and consent');
END;

-- SQLite REPLACE can otherwise delete a conflicting row without running
-- BEFORE DELETE when recursive_triggers is off. Refuse both conflict keys.
CREATE TRIGGER field_transfer_attestations_no_replace BEFORE INSERT ON field_transfer_attestations
WHEN EXISTS (
  SELECT 1 FROM field_transfer_attestations
  WHERE id=NEW.id OR (transfer_id=NEW.transfer_id AND first_day_id=NEW.first_day_id AND assessment_id=NEW.assessment_id)
)
BEGIN
  SELECT RAISE(ABORT, 'immutable transfer attestation');
END;

CREATE TRIGGER field_transfer_attestations_no_update BEFORE UPDATE ON field_transfer_attestations
BEGIN
  SELECT RAISE(ABORT, 'immutable transfer attestation');
END;

CREATE TRIGGER field_transfer_attestations_no_delete BEFORE DELETE ON field_transfer_attestations
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id=OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'immutable transfer attestation');
END;

-- An explicit local intake, not inferred from a user-supplied source type.
-- The only copy of the text is its private, immutable source version.
CREATE TABLE case_intakes (
  blueprint_id TEXT PRIMARY KEY REFERENCES blueprints(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL UNIQUE,
  source_id TEXT NOT NULL UNIQUE,
  source_sha256 TEXT NOT NULL CHECK(length(source_sha256)=64 AND source_sha256 NOT GLOB '*[^a-f0-9]*'),
  target_id TEXT NOT NULL,
  command_key TEXT NOT NULL UNIQUE CHECK(length(command_key)=64 AND command_key NOT GLOB '*[^a-f0-9]*'),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (blueprint_id,branch_id) REFERENCES branches(blueprint_id,id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id,source_id) REFERENCES sources(blueprint_id,id) ON DELETE CASCADE
) STRICT;

CREATE TRIGGER case_intake_owner BEFORE INSERT ON case_intakes
WHEN NOT EXISTS (
  SELECT 1 FROM branches b JOIN sources s ON s.blueprint_id=b.blueprint_id
  WHERE b.id=NEW.branch_id AND b.blueprint_id=NEW.blueprint_id AND b.rev=0 AND b.parent_id IS NULL
  AND s.id=NEW.source_id AND s.source_type='case_record' AND s.share_scope='private'
  AND s.version=1 AND s.sha256=NEW.source_sha256
)
BEGIN
  SELECT RAISE(ABORT,'invalid intake owner');
END;
CREATE TRIGGER case_intake_immutable BEFORE UPDATE ON case_intakes
BEGIN
  SELECT RAISE(ABORT,'immutable intake');
END;
CREATE TRIGGER case_intake_private BEFORE UPDATE OF share_scope ON sources
WHEN NEW.share_scope<>'private' AND EXISTS (SELECT 1 FROM case_intakes WHERE blueprint_id=OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT,'local case source');
END;

-- Append editor choices only. The digest commits to the exact previous
-- generation, branch revision, evidence and authorization. A clear is null.
CREATE TABLE case_mapping_versions (
  blueprint_id TEXT NOT NULL REFERENCES case_intakes(blueprint_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK(sequence>0),
  base_rev INTEGER NOT NULL CHECK(base_rev>=0),
  binding TEXT NOT NULL CHECK(length(binding)=64 AND binding NOT GLOB '*[^a-f0-9]*'),
  expected_receipt TEXT NOT NULL CHECK(length(expected_receipt)=64 AND expected_receipt NOT GLOB '*[^a-f0-9]*'),
  receipt TEXT NOT NULL UNIQUE CHECK(length(receipt)=64 AND receipt NOT GLOB '*[^a-f0-9]*'),
  choices_json TEXT NOT NULL CHECK(json_valid(choices_json) AND json_type(choices_json) IN ('object','null')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (blueprint_id,sequence),
  UNIQUE (blueprint_id,expected_receipt)
) STRICT;
CREATE TRIGGER case_mapping_immutable BEFORE UPDATE ON case_mapping_versions
BEGIN
  SELECT RAISE(ABORT,'immutable mapping');
END;

-- Append local attestations only. Epochs end at a new mapping or withdrawal.
CREATE TABLE case_reviews (
  blueprint_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence>0),
  mapping_sequence INTEGER NOT NULL CHECK(mapping_sequence>0),
  branch_id TEXT NOT NULL,
  base_rev INTEGER NOT NULL CHECK(base_rev>=0),
  target_id TEXT NOT NULL,
  mapping_receipt TEXT NOT NULL CHECK(length(mapping_receipt)=64 AND mapping_receipt NOT GLOB '*[^a-f0-9]*'),
  review_version INTEGER NOT NULL CHECK(review_version=1),
  expected_parent TEXT CHECK(expected_parent IS NULL OR (length(expected_parent)=64 AND expected_parent NOT GLOB '*[^a-f0-9]*')),
  command_key TEXT NOT NULL CHECK(length(command_key)=64 AND command_key NOT GLOB '*[^a-f0-9]*'),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB '*[^a-f0-9]*'),
  review_digest TEXT NOT NULL UNIQUE CHECK(length(review_digest)=64 AND review_digest NOT GLOB '*[^a-f0-9]*'),
  kind TEXT NOT NULL CHECK(kind IN ('window','prediction','revision','manifest','withdraw_review')),
  body_json TEXT NOT NULL CHECK(json_valid(body_json) AND json_type(body_json)='object'),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (blueprint_id,sequence),
  UNIQUE (blueprint_id,command_key),
  FOREIGN KEY (blueprint_id,mapping_sequence) REFERENCES case_mapping_versions(blueprint_id,sequence) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id,branch_id) REFERENCES branches(blueprint_id,id) ON DELETE CASCADE
) STRICT;

CREATE INDEX case_review_heads ON case_reviews(blueprint_id,mapping_sequence,sequence DESC);

CREATE TRIGGER case_review_owner BEFORE INSERT ON case_reviews
WHEN NOT EXISTS (
  SELECT 1 FROM case_mapping_versions m JOIN case_intakes i USING (blueprint_id)
  JOIN branches b ON b.id=i.branch_id AND b.blueprint_id=i.blueprint_id
  WHERE m.blueprint_id=NEW.blueprint_id AND m.sequence=NEW.mapping_sequence
    AND m.sequence=(SELECT MAX(sequence) FROM case_mapping_versions WHERE blueprint_id=NEW.blueprint_id)
    AND m.receipt=NEW.mapping_receipt AND m.base_rev=NEW.base_rev AND b.rev=NEW.base_rev
    AND i.branch_id=NEW.branch_id AND i.target_id=NEW.target_id
    AND EXISTS(SELECT 1 FROM json_each(m.choices_json,'$.picks'))
) OR NEW.sequence<>1+COALESCE((SELECT MAX(sequence) FROM case_reviews WHERE blueprint_id=NEW.blueprint_id),0)
  OR NEW.expected_parent IS NOT (SELECT review_digest FROM case_reviews
    WHERE blueprint_id=NEW.blueprint_id AND mapping_sequence=NEW.mapping_sequence ORDER BY sequence DESC LIMIT 1)
BEGIN
  SELECT RAISE(ABORT,'invalid review owner or generation');
END;

CREATE TRIGGER case_review_immutable BEFORE UPDATE ON case_reviews
BEGIN
  SELECT RAISE(ABORT,'immutable review');
END;

COMMIT;

PRAGMA user_version = 48;
