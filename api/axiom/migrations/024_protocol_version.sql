-- F09 follow-up: a protocol session is saved with the version it read, its
-- scored record carries the digest of the answers it was scored against, and the
-- rubric version travels with it.
BEGIN;
ALTER TABLE protocol_sessions ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE protocol_sessions ADD COLUMN record_digest TEXT;
ALTER TABLE protocol_sessions ADD COLUMN rubric_version TEXT;
COMMIT;

PRAGMA user_version = 24;
