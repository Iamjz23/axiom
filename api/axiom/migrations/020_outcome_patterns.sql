-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- M6.3: a reviewed abstraction of an outcome, indexed for reuse. It carries the
-- local applicability questions and a redacted pattern, never a price, a buyer
-- name, a worker identity or a claim of achieved savings.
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

CREATE TABLE outcome_hypotheses (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  pattern_id TEXT NOT NULL REFERENCES outcome_patterns(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  question TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'parked', 'tested')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
