-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Forward migration from schema 3 to schema 4: the bounded field trial record.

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
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
