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
  action TEXT NOT NULL CHECK (action IN ('deconstruct','challenge','rewire','drill','battle-card')),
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
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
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
  amended_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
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
  UNIQUE (blueprint_id, session_id)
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
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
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
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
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

PRAGMA user_version = 25;
COMMIT;
