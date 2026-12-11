-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Forward migration from schema 1 to schema 2: the import receipt table.
-- A fresh database gets the same table from schema.sql; this file exists so an
-- existing local notebook keeps its blueprints, sources and branches.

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
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, fingerprint),
  FOREIGN KEY (blueprint_id, source_id) REFERENCES sources(blueprint_id, id)
) STRICT;
