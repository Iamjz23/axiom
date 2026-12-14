-- One scalar recipe for a saved advanced board. No graph copy, customer
-- labels, case identifiers, source excerpts, user text or claimed verdict.
CREATE TABLE plan_probes (
  receipt TEXT PRIMARY KEY CHECK(length(receipt)=64 AND receipt NOT GLOB '*[^a-f0-9]*'),
  blueprint_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  base_rev INTEGER NOT NULL CHECK(base_rev>=0),
  scope_digest TEXT NOT NULL CHECK(length(scope_digest)=64 AND scope_digest NOT GLOB '*[^a-f0-9]*'),
  recipe_json TEXT NOT NULL CHECK(
    length(recipe_json)<=512 AND json_valid(recipe_json) AND json_type(recipe_json) IS 'object'
    AND json_extract(recipe_json,'$.version') IS 1
    AND json_extract(recipe_json,'$.base_rev') IS base_rev
    AND json_extract(recipe_json,'$.engine_version') IN ('routed-week/2','routed-week/3')
  ),
  witness_digest TEXT NOT NULL CHECK(length(witness_digest)=64 AND witness_digest NOT GLOB '*[^a-f0-9]*'),
  summary_json TEXT NOT NULL CHECK(
    length(summary_json)<=512 AND json_valid(summary_json)
    AND json_type(summary_json,'$.before') IS 'object' AND json_type(summary_json,'$.after') IS 'object'
  ),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (branch_id,base_rev,scope_digest,recipe_json),
  FOREIGN KEY (blueprint_id,branch_id) REFERENCES branches(blueprint_id,id) ON DELETE CASCADE
) STRICT;

CREATE TRIGGER plan_probe_revision BEFORE INSERT ON plan_probes
WHEN NOT EXISTS (
  SELECT 1 FROM branches AS b JOIN branches AS p ON b.parent_id=p.id AND b.blueprint_id=p.blueprint_id
  WHERE b.id=NEW.branch_id AND b.blueprint_id=NEW.blueprint_id AND b.rev=NEW.base_rev
    AND b.parent_rev=p.rev AND json_extract(b.graph_json,'$.schema_version') IN (3,4)
) OR (SELECT count(*) FROM plan_probes WHERE branch_id=NEW.branch_id AND base_rev=NEW.base_rev)>=32
BEGIN
  SELECT RAISE(ABORT, 'probe needs a current revision and a free slot');
END;

CREATE TRIGGER plan_probe_no_update BEFORE UPDATE ON plan_probes
BEGIN
  SELECT RAISE(ABORT, 'immutable plan probe');
END;

-- Explicit project deletion may cascade. Ordinary branch deletion checks history.
CREATE TRIGGER plan_probe_no_delete BEFORE DELETE ON plan_probes
WHEN EXISTS (SELECT 1 FROM branches WHERE id=OLD.branch_id)
BEGIN
  SELECT RAISE(ABORT, 'immutable plan probe');
END;
