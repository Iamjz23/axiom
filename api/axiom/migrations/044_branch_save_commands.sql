-- A material save is a CAS on a specific branch revision. Keep only its
-- opaque key and scoped digest, never a second copy of the private graph.
CREATE TABLE branch_save_commands (
  command_id TEXT PRIMARY KEY CHECK (length(command_id)=32 AND command_id NOT GLOB '*[^0-9a-f]*'),
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  base_rev INTEGER NOT NULL CHECK (base_rev>=0),
  result_rev INTEGER NOT NULL CHECK (result_rev=base_rev+1),
  request_digest TEXT NOT NULL CHECK (length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
  actor_kind TEXT NOT NULL DEFAULT 'local' CHECK (actor_kind='local'),
  policy_version TEXT NOT NULL CHECK (length(policy_version) BETWEEN 1 AND 48),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (branch_id, result_rev)
) STRICT;

CREATE TRIGGER save_command_revision BEFORE INSERT ON branch_save_commands
WHEN NOT EXISTS (SELECT 1 FROM branches WHERE id=NEW.branch_id AND rev=NEW.result_rev)
BEGIN
  SELECT RAISE(ABORT, 'save command requires its accepted revision');
END;

CREATE TRIGGER save_command_no_update BEFORE UPDATE ON branch_save_commands
BEGIN
  SELECT RAISE(ABORT, 'save commands are immutable');
END;

-- This is operational retry metadata. Existing deletion rules for a branch
-- still apply; once its parent row is gone, cascade its acknowledgements too.
CREATE TRIGGER save_command_no_delete BEFORE DELETE ON branch_save_commands
WHEN EXISTS (SELECT 1 FROM branches WHERE id=OLD.branch_id)
BEGIN
  SELECT RAISE(ABORT, 'save commands are immutable');
END;
