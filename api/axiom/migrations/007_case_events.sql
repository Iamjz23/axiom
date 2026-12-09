-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Forward migration from schema 6 to schema 7: the observed trace.
--
-- Handbook section 4, "case_events": "Batch, case key, event identity, activity,
-- recorded timestamp, lifecycle, role, original row locator, ordering certainty."
-- An event is written once, when an import is confirmed, and never edited: the
-- trace is an observation of the file, not a re-interpretation of it.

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
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE INDEX case_events_by_case ON case_events(blueprint_id, case_key);
