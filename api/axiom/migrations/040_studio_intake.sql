-- Studio metadata deliberately excludes graph bytes and private excerpt text.
-- The source store remains the one owner of excerpts and their permissions.
CREATE TABLE studio_imports (
  blueprint_id TEXT PRIMARY KEY REFERENCES blueprints(id) ON DELETE CASCADE,
  metadata_json TEXT NOT NULL CHECK (json_valid(metadata_json)
    AND json_type(metadata_json) = 'object' AND json_extract(metadata_json, '$.version') IS 1),
  fingerprints_json TEXT NOT NULL CHECK (json_valid(fingerprints_json) AND json_type(fingerprints_json) = 'object'),
  has_observations INTEGER NOT NULL CHECK (has_observations IN (0, 1))
) STRICT;

CREATE VIEW studio_ground_truth AS
SELECT b.blueprint_id, b.id AS branch_id
FROM branches b
WHERE b.parent_id IS NULL AND (
  EXISTS (SELECT 1 FROM studio_imports s WHERE s.blueprint_id=b.blueprint_id AND s.has_observations=1)
  OR EXISTS (SELECT 1 FROM imports i WHERE i.blueprint_id=b.blueprint_id AND i.status='committed' AND i.rows_imported>0)
);

CREATE TRIGGER studio_ground_truth_guard BEFORE UPDATE OF graph_json ON branches
WHEN OLD.parent_id IS NULL AND EXISTS (SELECT 1 FROM studio_ground_truth WHERE branch_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'ground truth is immutable: fork a variant before editing');
END;
