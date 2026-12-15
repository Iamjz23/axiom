-- Older inspectors generated CASE-S1 / CASE-E1 / CASE-U1 lists on mode
-- selection. Preserve the saved file, but do not freeze that exact unsourced
-- seed. Older explicitly ordered cohorts otherwise retain protection. New
-- manual cohorts require evidence or explicit confirmation, never an ID guess.
CREATE TABLE studio_legacy_observations (
  blueprint_id TEXT PRIMARY KEY REFERENCES blueprints(id) ON DELETE CASCADE
) STRICT;

WITH prior AS MATERIALIZED (
  SELECT b.blueprint_id, json_extract(n.value, '$.data.observedCases') AS cases,
         COALESCE(json_extract(n.value, '$.data.standardCases'), 0) AS ordinary,
         COALESCE(json_extract(n.value, '$.data.exceptionCases'), 0) AS exceptions,
         COALESCE(json_extract(n.value, '$.data.missingCases'), 0) AS missing
  FROM branches b, json_each(b.graph_json, '$.nodes') n
  WHERE b.parent_id IS NULL AND n.type='object'
    AND json_extract(n.value, '$.data.family')='decision'
    AND json_extract(n.value, '$.data.order')='observed'
    AND json_extract(n.value, '$.data.provenance.observedCases') IS NULL
    AND json_array_length(n.value, '$.data.observedCases')>0
)
INSERT INTO studio_legacy_observations(blueprint_id)
SELECT DISTINCT p.blueprint_id FROM prior p
WHERE json_array_length(p.cases) <> ordinary + exceptions + missing
   OR EXISTS (
     SELECT 1 FROM json_each(p.cases) c
     WHERE json_extract(c.value, '$.route') IS NOT CASE
       WHEN c.key < ordinary THEN 'standard'
       WHEN c.key < ordinary + exceptions THEN 'exception' ELSE 'unknown' END
       OR (json_extract(c.value, '$.id') IS NOT CASE
         WHEN c.key < ordinary THEN 'CASE-S' || (c.key + 1)
         WHEN c.key < ordinary + exceptions THEN 'CASE-E' || (c.key - ordinary + 1)
         ELSE 'CASE-U' || (c.key - ordinary - exceptions + 1) END
         AND NOT (ordinary=1 AND exceptions=0 AND missing=0 AND json_extract(c.value, '$.id')='CASE-1'))
   );

DROP TRIGGER studio_ground_truth_guard;
DROP VIEW studio_ground_truth;

CREATE VIEW studio_ground_truth AS
SELECT b.blueprint_id, b.id AS branch_id
FROM branches b
WHERE b.parent_id IS NULL AND (
  EXISTS (SELECT 1 FROM studio_imports s WHERE s.blueprint_id=b.blueprint_id AND s.has_observations=1)
  OR EXISTS (SELECT 1 FROM imports i WHERE i.blueprint_id=b.blueprint_id AND i.status='committed' AND i.rows_imported>0)
  OR EXISTS (SELECT 1 FROM studio_legacy_observations l WHERE l.blueprint_id=b.blueprint_id)
  OR (instr(b.graph_json, '"observedCases"')>0 AND EXISTS (
    SELECT 1 FROM json_each(b.graph_json, '$.nodes') n
    WHERE n.type='object' AND json_extract(n.value, '$.data.family')='decision'
      AND json_extract(n.value, '$.data.order')='observed'
      AND json_array_length(n.value, '$.data.observedCases')>0 AND (
        json_extract(n.value, '$.data.provenance.observedCases')='observed'
        OR (json_extract(n.value, '$.data.provenance.observedCases') IS NULL AND EXISTS (
          SELECT 1 FROM json_each(n.value, '$.data.observedCases') c
          WHERE c.type='object' AND length(trim(json_extract(c.value, '$.source')))>0
        ))
      )
  ))
);

CREATE TRIGGER studio_ground_truth_guard BEFORE UPDATE OF graph_json ON branches
WHEN OLD.parent_id IS NULL AND EXISTS (SELECT 1 FROM studio_ground_truth WHERE branch_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'ground truth is immutable: fork a variant before editing');
END;
