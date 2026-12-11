-- axiom: foreign_keys=off
-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- The directive on the first line asks the runner to switch foreign-key
-- enforcement off around the transaction (SQLite cannot change it inside one) and
-- to run PRAGMA foreign_key_check before COMMIT: two tables are rebuilt, and
-- dropping protocol_sessions with enforcement on would cascade into the
-- append-only protocol_assessments.
--
-- UX-09 follow-up (schema 36):
--  1. protocol_sessions: one draft per case (blueprint, browser session, case key)
--     instead of one per browser session, and the practice context as typed
--     columns. Rows written before this migration keep every value they had. Their
--     case key is the one the draft was saved under (context.case_key) or, for the
--     oldest rows, the notebook plus the branch the draft names, which is the same
--     convention the panel uses. Their observer, assistance and evidence links stay
--     in the legacy `__practice` answers key (practice_typed = 0) and are read from
--     there; nothing is copied into the typed columns, so nothing is invented.
--  2. protocol_assessments: typed observer / start / active-time columns; the
--     evidence links are rows of protocol_assessment_evidence.
--  3. assessor_decisions: the CHECK also admits 'inconclusive' (handbook: an
--     independent review is accepted, disputed or inconclusive). SQLite cannot alter
--     a CHECK, so the table is rebuilt with its rows, indexes and triggers.

-- 1. protocol_sessions ------------------------------------------------------
CREATE TABLE protocol_sessions_backup AS SELECT * FROM protocol_sessions;
DROP TABLE protocol_sessions;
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

INSERT INTO protocol_sessions(
  id, blueprint_id, branch_id, session_id, answers_json, marks_json, notes_json,
  unanswered, next_evidence, outcome, record_json, version, record_digest,
  rubric_version, created_at, updated_at, draft_state, context_json, autosaved_at,
  case_key)
SELECT
  id, blueprint_id, branch_id, session_id, answers_json, marks_json, notes_json,
  unanswered, next_evidence, outcome, record_json, version, record_digest,
  rubric_version, created_at, updated_at, draft_state, context_json, autosaved_at,
  COALESCE(
    NULLIF(trim(json_extract(context_json, '$.case_key')), ''),
    blueprint_id || ':' || COALESCE(branch_id, 'baseline'))
FROM protocol_sessions_backup ORDER BY rowid;

DROP TABLE protocol_sessions_backup;
CREATE UNIQUE INDEX protocol_sessions_by_blueprint_id ON protocol_sessions(blueprint_id, id);

-- 2. protocol_assessments ---------------------------------------------------
ALTER TABLE protocol_assessments ADD COLUMN observer TEXT;
ALTER TABLE protocol_assessments ADD COLUMN started_at TEXT;
ALTER TABLE protocol_assessments ADD COLUMN active_ms INTEGER NOT NULL DEFAULT 0 CHECK (active_ms >= 0);
ALTER TABLE protocol_assessments ADD COLUMN practice_typed INTEGER NOT NULL DEFAULT 0 CHECK (practice_typed IN (0, 1));


-- 3. assessor_decisions -----------------------------------------------------
CREATE TABLE assessor_decisions_backup AS SELECT * FROM assessor_decisions;
DROP TABLE assessor_decisions;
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

INSERT INTO assessor_decisions(
  id, blueprint_id, assessment_id, assessment_version, assessor, assessor_ref, decision,
  note, independence, supersedes_decision_id, recorded_at)
SELECT
  id, blueprint_id, assessment_id, assessment_version, assessor, assessor_ref, decision,
  note, independence, supersedes_decision_id, recorded_at
FROM assessor_decisions_backup ORDER BY rowid;

DROP TABLE assessor_decisions_backup;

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

-- 4. evidence links ----------------------------------------------------------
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
