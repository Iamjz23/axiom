-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- W4b.1 / UX-01: the durable investigation intent. One row per blueprint, stated
-- before the work starts: which path (a role, a workflow or an offer), the
-- decision and the person who owns it, the evidence already held, the artifact
-- needed by the end of the day, and how the board began. A fork is a branch
-- inside the same blueprint, so the intent is shared by construction; only the
-- return-screen marker records which branch and revision was last seen.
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
