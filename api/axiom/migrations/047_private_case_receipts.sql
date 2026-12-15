-- An explicit local intake, not inferred from a user-supplied source type.
-- The only copy of the text is its private, immutable source version.
CREATE TABLE case_intakes (
  blueprint_id TEXT PRIMARY KEY REFERENCES blueprints(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL UNIQUE,
  source_id TEXT NOT NULL UNIQUE,
  source_sha256 TEXT NOT NULL CHECK(length(source_sha256)=64 AND source_sha256 NOT GLOB '*[^a-f0-9]*'),
  target_id TEXT NOT NULL,
  command_key TEXT NOT NULL UNIQUE CHECK(length(command_key)=64 AND command_key NOT GLOB '*[^a-f0-9]*'),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (blueprint_id,branch_id) REFERENCES branches(blueprint_id,id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id,source_id) REFERENCES sources(blueprint_id,id) ON DELETE CASCADE
) STRICT;

CREATE TRIGGER case_intake_owner BEFORE INSERT ON case_intakes
WHEN NOT EXISTS (
  SELECT 1 FROM branches b JOIN sources s ON s.blueprint_id=b.blueprint_id
  WHERE b.id=NEW.branch_id AND b.blueprint_id=NEW.blueprint_id AND b.rev=0 AND b.parent_id IS NULL
  AND s.id=NEW.source_id AND s.source_type='case_record' AND s.share_scope='private'
  AND s.version=1 AND s.sha256=NEW.source_sha256
)
BEGIN
  SELECT RAISE(ABORT,'invalid intake owner');
END;
CREATE TRIGGER case_intake_immutable BEFORE UPDATE ON case_intakes
BEGIN
  SELECT RAISE(ABORT,'immutable intake');
END;
CREATE TRIGGER case_intake_private BEFORE UPDATE OF share_scope ON sources
WHEN NEW.share_scope<>'private' AND EXISTS (SELECT 1 FROM case_intakes WHERE blueprint_id=OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT,'local case source');
END;

-- Append editor choices only. The digest commits to the exact previous
-- generation, branch revision, evidence and authorization. A clear is null.
CREATE TABLE case_mapping_versions (
  blueprint_id TEXT NOT NULL REFERENCES case_intakes(blueprint_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK(sequence>0),
  base_rev INTEGER NOT NULL CHECK(base_rev>=0),
  binding TEXT NOT NULL CHECK(length(binding)=64 AND binding NOT GLOB '*[^a-f0-9]*'),
  expected_receipt TEXT NOT NULL CHECK(length(expected_receipt)=64 AND expected_receipt NOT GLOB '*[^a-f0-9]*'),
  receipt TEXT NOT NULL UNIQUE CHECK(length(receipt)=64 AND receipt NOT GLOB '*[^a-f0-9]*'),
  choices_json TEXT NOT NULL CHECK(json_valid(choices_json) AND json_type(choices_json) IN ('object','null')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (blueprint_id,sequence),
  UNIQUE (blueprint_id,expected_receipt)
) STRICT;
CREATE TRIGGER case_mapping_immutable BEFORE UPDATE ON case_mapping_versions
BEGIN
  SELECT RAISE(ABORT,'immutable mapping');
END;
