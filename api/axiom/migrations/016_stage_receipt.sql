-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- DATA-2: a stage keeps a durable link to the receipt it produced, so an
-- identical retry can be answered after the temporary bytes are gone.
--
-- `claim` is a compare-and-swap marker for the commit itself: it is set before
-- the import transaction and cleared after the stage is finalized. A cancel and
-- a commit therefore cannot both win, and a crash between them leaves a
-- resumable record rather than a silently half-committed stage.

ALTER TABLE import_staging ADD COLUMN receipt_import_id TEXT;
ALTER TABLE import_staging ADD COLUMN mapping_digest TEXT;
ALTER TABLE import_staging ADD COLUMN claim TEXT;

-- The resolved file scope is stored, not re-derived from a partial map: a file
-- is shareable only when every header column was explicitly cleared.
ALTER TABLE imports ADD COLUMN share_scope TEXT NOT NULL DEFAULT 'private'
  CHECK (share_scope IN ('private', 'shareable'));
