-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Forward migration from schema 2 to schema 3: the frozen comparison run.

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
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (blueprint_id, baseline_branch_id) REFERENCES branches(blueprint_id, id),
  FOREIGN KEY (blueprint_id, candidate_branch_id) REFERENCES branches(blueprint_id, id)
) STRICT;
