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

PRAGMA user_version = 1;
COMMIT;
