-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- M7.1: an assessment is attributable to its own case and session. It keeps the
-- learner's answer and outcome, the stable rubric version and revision it was
-- graded against, the help used, the follow-up state, and an independent
-- assessor decision that never overwrites the learner's record.
CREATE TABLE assessments (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  branch_id TEXT,
  session_id TEXT NOT NULL,
  case_key TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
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
