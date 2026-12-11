-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Forward migration from schema 5 to schema 6: a bounded staging file for a
-- large import (handbook section 4: "stream the file through the local service.
-- Track a bounded temporary file and an import ID. Commit only after source, row
-- counts and normalized units are confirmed. Cancellation removes temporary
-- staging and leaves the branch intact.").
--
-- The row points at a file under the data directory's staging folder; the bytes
-- and digest are recorded so a commit can prove it read the same file a preview
-- did.

CREATE TABLE import_staging (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*'),
  state TEXT NOT NULL CHECK (state IN ('staged', 'previewed', 'committed', 'cancelled')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE INDEX import_staging_by_blueprint ON import_staging(blueprint_id, state);
