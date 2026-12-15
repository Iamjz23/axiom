-- A recorded declaration is NOT an independent pass. The field reader must
-- re-check consent, evidence, eligibility, chronology and exact versions at
-- read time. Older grades retain their original meaning: no backfill.
CREATE TABLE field_transfer_attestations (
  id TEXT PRIMARY KEY CHECK(length(trim(id)) > 0),
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  transfer_id TEXT NOT NULL,
  first_day_id TEXT NOT NULL,
  assessment_id TEXT NOT NULL,
  assessment_digest TEXT NOT NULL CHECK(length(assessment_digest)=64 AND assessment_digest NOT GLOB '*[^a-f0-9]*'),
  assessor_key TEXT NOT NULL CHECK(length(assessor_key)=64 AND assessor_key NOT GLOB '*[^a-f0-9]*'),
  unseen INTEGER CHECK(unseen IN (0,1)),
  blind_to_method INTEGER CHECK(blind_to_method IN (0,1)),
  independent INTEGER CHECK(independent IN (0,1)),
  real_evidence INTEGER CHECK(real_evidence IN (0,1)),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(transfer_id,first_day_id,assessment_id),
  FOREIGN KEY (blueprint_id,transfer_id) REFERENCES field_transfer_attempts(blueprint_id,id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id,first_day_id) REFERENCES field_first_day(blueprint_id,id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id,assessment_id) REFERENCES protocol_assessments(blueprint_id,id) ON DELETE CASCADE
) STRICT;

-- Follow replacement chains, not just a case label: the original attempt may
-- reference an older row, but only its own latest descendants can be attested.
CREATE TRIGGER field_transfer_attestations_scope BEFORE INSERT ON field_transfer_attestations
WHEN NOT EXISTS (
  WITH RECURSIVE
    days(id) AS (
      SELECT NEW.first_day_id
      UNION SELECT d.supersedes_id FROM field_first_day d JOIN days ON d.id=days.id
        WHERE d.blueprint_id=NEW.blueprint_id AND d.supersedes_id IS NOT NULL
    ),
    grades(id) AS (
      SELECT NEW.assessment_id
      UNION SELECT a.supersedes_id FROM protocol_assessments a JOIN grades ON a.id=grades.id
        WHERE a.blueprint_id=NEW.blueprint_id AND a.supersedes_id IS NOT NULL
    )
  SELECT 1 FROM field_transfer_attempts t
    JOIN field_enrolments e ON e.id=t.enrolment_id AND e.blueprint_id=t.blueprint_id
    JOIN field_first_day d ON d.id=NEW.first_day_id AND d.blueprint_id=t.blueprint_id
    JOIN protocol_assessments a ON a.id=NEW.assessment_id AND a.blueprint_id=t.blueprint_id
  WHERE t.id=NEW.transfer_id AND t.blueprint_id=NEW.blueprint_id
    AND e.consent='granted' AND d.enrolment_id=e.id AND d.case_key<>t.transfer_case_key
    AND a.case_key=t.transfer_case_key AND a.record_digest=NEW.assessment_digest
    AND t.first_day_id IN (SELECT id FROM days) AND t.protocol_assessment_id IN (SELECT id FROM grades)
    AND NOT EXISTS (SELECT 1 FROM field_enrolment_events WHERE enrolment_id=e.id AND kind='withdrew')
    AND NOT EXISTS (SELECT 1 FROM field_transfer_attempts WHERE supersedes_id=t.id)
    AND NOT EXISTS (SELECT 1 FROM field_first_day WHERE supersedes_id=d.id)
    AND NOT EXISTS (SELECT 1 FROM protocol_assessments WHERE supersedes_id=a.id)
)
BEGIN
  SELECT RAISE(ABORT, 'transfer attestation requires current linked records and consent');
END;

-- SQLite REPLACE can otherwise delete a conflicting row without running
-- BEFORE DELETE when recursive_triggers is off. Refuse both conflict keys.
CREATE TRIGGER field_transfer_attestations_no_replace BEFORE INSERT ON field_transfer_attestations
WHEN EXISTS (
  SELECT 1 FROM field_transfer_attestations
  WHERE id=NEW.id OR (transfer_id=NEW.transfer_id AND first_day_id=NEW.first_day_id AND assessment_id=NEW.assessment_id)
)
BEGIN
  SELECT RAISE(ABORT, 'immutable transfer attestation');
END;

CREATE TRIGGER field_transfer_attestations_no_update BEFORE UPDATE ON field_transfer_attestations
BEGIN
  SELECT RAISE(ABORT, 'immutable transfer attestation');
END;

CREATE TRIGGER field_transfer_attestations_no_delete BEFORE DELETE ON field_transfer_attestations
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id=OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'immutable transfer attestation');
END;
