-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- F09: the field-experience protocol is a session record, not transient panel
-- state. One session per notebook and browser session, saved explicitly.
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
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, session_id)
) STRICT;
