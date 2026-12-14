-- A ghost stores the raw assumptions that were actually accepted, never an
-- outcome. Its guard stamps must be recomputed on exact current revisions.
CREATE TABLE synthesis_lineage (
  branch_id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL,
  parent_id TEXT NOT NULL,
  parent_rev INTEGER NOT NULL CHECK (parent_rev >= 0),
  child_rev INTEGER NOT NULL CHECK (child_rev=0),
  inputs_json TEXT NOT NULL CHECK (
    json_valid(inputs_json) AND json_type(inputs_json) IS 'object'
    AND json_extract(inputs_json, '$.version') IS 1 AND length(inputs_json)<=4096
  ),
  FOREIGN KEY (blueprint_id, branch_id) REFERENCES branches(blueprint_id, id),
  FOREIGN KEY (blueprint_id, parent_id) REFERENCES branches(blueprint_id, id)
) STRICT;

CREATE TRIGGER synthesis_fork_guard BEFORE INSERT ON synthesis_lineage
WHEN NOT EXISTS (
  SELECT 1 FROM branches c JOIN branches p ON p.id=c.parent_id AND p.blueprint_id=c.blueprint_id
  WHERE c.id=NEW.branch_id AND c.blueprint_id=NEW.blueprint_id AND c.rev=NEW.child_rev
    AND c.parent_id=NEW.parent_id AND c.parent_rev=NEW.parent_rev AND p.rev=NEW.parent_rev
)
BEGIN
  SELECT RAISE(ABORT, 'synthesis requires the exact newly created fork');
END;

CREATE TRIGGER synthesis_input_guard BEFORE UPDATE ON synthesis_lineage
BEGIN
  SELECT RAISE(ABORT, 'synthesis inputs describe an immutable fork');
END;
