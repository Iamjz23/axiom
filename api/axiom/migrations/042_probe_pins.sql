-- A local, immutable recipe for replay against exactly one saved revision.
-- Never snapshot the board, source material, case rows or a claimed verdict.
CREATE TABLE probe_pins (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  base_rev INTEGER NOT NULL CHECK (base_rev >= 0),
  version INTEGER NOT NULL CHECK (version = 1),
  engine_version TEXT NOT NULL CHECK (engine_version IN ('serial-week/1', 'routed-week/1')),
  library_version TEXT NOT NULL CHECK (library_version = 'stress-library/3'),
  faults_json TEXT NOT NULL CHECK (
    json_valid(faults_json) AND json_type(faults_json) IS 'array'
    AND json_array_length(faults_json) BETWEEN 1 AND 3 AND length(faults_json) <= 1024
  ),
  result_digest TEXT NOT NULL CHECK (length(result_digest) = 16 AND result_digest NOT GLOB '*[^a-f0-9]*'),
  UNIQUE (branch_id, base_rev, faults_json),
  FOREIGN KEY (blueprint_id, branch_id) REFERENCES branches(blueprint_id, id)
) STRICT;

CREATE TRIGGER probe_pin_revision_guard BEFORE INSERT ON probe_pins
WHEN NOT EXISTS (
  SELECT 1 FROM branches WHERE id=NEW.branch_id AND blueprint_id=NEW.blueprint_id AND rev=NEW.base_rev
) OR (SELECT count(*) FROM probe_pins WHERE branch_id=NEW.branch_id AND base_rev=NEW.base_rev)>=32
BEGIN
  SELECT RAISE(ABORT, 'pin needs current revision and an available slot');
END;

CREATE TRIGGER probe_pin_update_guard BEFORE UPDATE ON probe_pins
BEGIN
  SELECT RAISE(ABORT, 'probe recipes are immutable');
END;
