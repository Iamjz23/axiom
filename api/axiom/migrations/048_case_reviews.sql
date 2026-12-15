-- Append local attestations only. Epochs end at a new mapping or withdrawal.
CREATE TABLE case_reviews (
  blueprint_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence>0),
  mapping_sequence INTEGER NOT NULL CHECK(mapping_sequence>0),
  branch_id TEXT NOT NULL,
  base_rev INTEGER NOT NULL CHECK(base_rev>=0),
  target_id TEXT NOT NULL,
  mapping_receipt TEXT NOT NULL CHECK(length(mapping_receipt)=64 AND mapping_receipt NOT GLOB '*[^a-f0-9]*'),
  review_version INTEGER NOT NULL CHECK(review_version=1),
  expected_parent TEXT CHECK(expected_parent IS NULL OR (length(expected_parent)=64 AND expected_parent NOT GLOB '*[^a-f0-9]*')),
  command_key TEXT NOT NULL CHECK(length(command_key)=64 AND command_key NOT GLOB '*[^a-f0-9]*'),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB '*[^a-f0-9]*'),
  review_digest TEXT NOT NULL UNIQUE CHECK(length(review_digest)=64 AND review_digest NOT GLOB '*[^a-f0-9]*'),
  kind TEXT NOT NULL CHECK(kind IN ('window','prediction','revision','manifest','withdraw_review')),
  body_json TEXT NOT NULL CHECK(json_valid(body_json) AND json_type(body_json)='object'),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (blueprint_id,sequence),
  UNIQUE (blueprint_id,command_key),
  FOREIGN KEY (blueprint_id,mapping_sequence) REFERENCES case_mapping_versions(blueprint_id,sequence) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id,branch_id) REFERENCES branches(blueprint_id,id) ON DELETE CASCADE
) STRICT;

CREATE INDEX case_review_heads ON case_reviews(blueprint_id,mapping_sequence,sequence DESC);

CREATE TRIGGER case_review_owner BEFORE INSERT ON case_reviews
WHEN NOT EXISTS (
  SELECT 1 FROM case_mapping_versions m JOIN case_intakes i USING (blueprint_id)
  JOIN branches b ON b.id=i.branch_id AND b.blueprint_id=i.blueprint_id
  WHERE m.blueprint_id=NEW.blueprint_id AND m.sequence=NEW.mapping_sequence
    AND m.sequence=(SELECT MAX(sequence) FROM case_mapping_versions WHERE blueprint_id=NEW.blueprint_id)
    AND m.receipt=NEW.mapping_receipt AND m.base_rev=NEW.base_rev AND b.rev=NEW.base_rev
    AND i.branch_id=NEW.branch_id AND i.target_id=NEW.target_id
    AND EXISTS(SELECT 1 FROM json_each(m.choices_json,'$.picks'))
) OR NEW.sequence<>1+COALESCE((SELECT MAX(sequence) FROM case_reviews WHERE blueprint_id=NEW.blueprint_id),0)
  OR NEW.expected_parent IS NOT (SELECT review_digest FROM case_reviews
    WHERE blueprint_id=NEW.blueprint_id AND mapping_sequence=NEW.mapping_sequence ORDER BY sequence DESC LIMIT 1)
BEGIN
  SELECT RAISE(ABORT,'invalid review owner or generation');
END;

CREATE TRIGGER case_review_immutable BEFORE UPDATE ON case_reviews
BEGIN
  SELECT RAISE(ABORT,'immutable review');
END;
