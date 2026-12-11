-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- W3c / PROOF-2, PROOF-3, M6.3: an append-only withdrawal record (a withdraw and,
-- later, a reinstate that names it), an append-only rival record for the review
-- drawer, and the sample / period / adverse-case fields an outcome pattern needs
-- so rates are pooled by their numerators and denominators, never averaged.

-- ------------------------------------------------------------------ withdrawals
-- A withdrawal is the one authority for "this item no longer leaves the app".
-- The row names what it withdraws and why; it is never edited or deleted. A
-- reinstatement is another row that names the withdrawal it lifts. The current
-- state of a subject is its newest row.
CREATE TABLE withdrawals (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN (
    'source', 'field_log', 'claim', 'field', 'calculation', 'document', 'selection',
    'outcome_pattern')),
  subject_id TEXT NOT NULL CHECK (length(trim(subject_id)) > 0),
  action TEXT NOT NULL CHECK (action IN ('withdraw', 'reinstate')),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  actor TEXT NOT NULL CHECK (length(trim(actor)) > 0),
  -- The scope a source or observation had when it was withdrawn.
  prior_scope TEXT CHECK (prior_scope IS NULL OR prior_scope IN ('private', 'shareable')),
  -- The review this withdrawal overrides, when the drawer was opened from one.
  review_event_id TEXT,
  -- A reinstatement names the withdrawal it lifts.
  supersedes_withdrawal_id TEXT,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  FOREIGN KEY (blueprint_id, review_event_id) REFERENCES review_events(blueprint_id, id),
  FOREIGN KEY (blueprint_id, supersedes_withdrawal_id) REFERENCES withdrawals(blueprint_id, id),
  CHECK ((action = 'reinstate') = (supersedes_withdrawal_id IS NOT NULL)),
  CHECK (supersedes_withdrawal_id IS NULL OR supersedes_withdrawal_id <> id)
) STRICT;

CREATE INDEX withdrawals_by_subject ON withdrawals(blueprint_id, subject_kind, subject_id);
CREATE UNIQUE INDEX withdrawals_one_lift
  ON withdrawals(supersedes_withdrawal_id) WHERE supersedes_withdrawal_id IS NOT NULL;

-- The subject exists in this blueprint.
CREATE TRIGGER withdrawals_ownership BEFORE INSERT ON withdrawals
WHEN NOT (CASE NEW.subject_kind
    WHEN 'source' THEN EXISTS (
      SELECT 1 FROM sources WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'field_log' THEN EXISTS (
      SELECT 1 FROM field_logs WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'outcome_pattern' THEN EXISTS (
      SELECT 1 FROM outcome_patterns WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'claim' THEN EXISTS (
      SELECT 1 FROM branches b, json_each(b.graph_json, '$.nodes') n
      WHERE b.blueprint_id = NEW.blueprint_id
        AND json_extract(n.value, '$.id') = NEW.subject_id
        AND json_extract(n.value, '$.data.family') = 'evidence')
    ELSE EXISTS (
      SELECT 1 FROM claim_dependencies
      WHERE blueprint_id = NEW.blueprint_id AND child_kind = NEW.subject_kind
        AND child_id = NEW.subject_id)
    END)
BEGIN
  SELECT RAISE(ABORT, 'a withdrawal names an item of this blueprint');
END;

-- The two moves alternate: a withdraw is allowed when the subject stands, a
-- reinstate only when its newest row is the withdraw it names.
CREATE TRIGGER withdrawals_sequence BEFORE INSERT ON withdrawals
WHEN (NEW.action = 'withdraw' AND COALESCE((
    SELECT w.action FROM withdrawals w
    WHERE w.blueprint_id = NEW.blueprint_id AND w.subject_kind = NEW.subject_kind
      AND w.subject_id = NEW.subject_id
    ORDER BY w.rowid DESC LIMIT 1), 'reinstate') = 'withdraw')
  OR (NEW.action = 'reinstate' AND NOT EXISTS (
    SELECT 1 FROM withdrawals w
    WHERE w.id = NEW.supersedes_withdrawal_id AND w.blueprint_id = NEW.blueprint_id
      AND w.action = 'withdraw' AND w.subject_kind = NEW.subject_kind
      AND w.subject_id = NEW.subject_id
      AND w.rowid = (
        SELECT MAX(x.rowid) FROM withdrawals x
        WHERE x.blueprint_id = w.blueprint_id AND x.subject_kind = w.subject_kind
          AND x.subject_id = w.subject_id)))
BEGIN
  SELECT RAISE(ABORT, 'a withdrawal alternates with its reinstatement');
END;

CREATE TRIGGER withdrawals_no_update BEFORE UPDATE ON withdrawals
BEGIN
  SELECT RAISE(ABORT, 'a withdrawal is append-only; record a reinstatement that names it');
END;

CREATE TRIGGER withdrawals_no_delete BEFORE DELETE ON withdrawals
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a withdrawal is append-only; record a reinstatement that names it');
END;

-- --------------------------------------------------------------------- rivals
-- "Record rival" in the review drawer: a competing explanation for an item and
-- the observation that would tell the two apart. Appended, never edited.
CREATE TABLE rival_records (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN (
    'claim', 'source', 'field_log', 'trial_measurement', 'trial_observation',
    'commercial_artifact')),
  subject_id TEXT NOT NULL CHECK (length(trim(subject_id)) > 0),
  rival TEXT NOT NULL CHECK (length(trim(rival)) > 0),
  distinguishing_observation TEXT NOT NULL CHECK (length(trim(distinguishing_observation)) > 0),
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id)
) STRICT;

CREATE INDEX rival_records_by_subject ON rival_records(blueprint_id, subject_kind, subject_id);

CREATE TRIGGER rival_records_ownership BEFORE INSERT ON rival_records
WHEN NOT (CASE NEW.subject_kind
    WHEN 'source' THEN EXISTS (
      SELECT 1 FROM sources WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'field_log' THEN EXISTS (
      SELECT 1 FROM field_logs WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'trial_measurement' THEN EXISTS (
      SELECT 1 FROM trial_measurements WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'trial_observation' THEN EXISTS (
      SELECT 1 FROM trial_observations o JOIN trials t ON t.id = o.trial_id
      WHERE o.id = NEW.subject_id AND t.blueprint_id = NEW.blueprint_id)
    WHEN 'commercial_artifact' THEN EXISTS (
      SELECT 1 FROM commercial_artifacts WHERE id = NEW.subject_id AND blueprint_id = NEW.blueprint_id)
    WHEN 'claim' THEN EXISTS (
      SELECT 1 FROM branches b, json_each(b.graph_json, '$.nodes') n
      WHERE b.blueprint_id = NEW.blueprint_id
        AND json_extract(n.value, '$.id') = NEW.subject_id
        AND json_extract(n.value, '$.data.family') = 'evidence')
    ELSE 0 END)
BEGIN
  SELECT RAISE(ABORT, 'a rival names an item of this blueprint');
END;

CREATE TRIGGER rival_records_no_update BEFORE UPDATE ON rival_records
BEGIN
  SELECT RAISE(ABORT, 'a rival record is append-only');
END;

CREATE TRIGGER rival_records_no_delete BEFORE DELETE ON rival_records
WHEN EXISTS (SELECT 1 FROM blueprints WHERE id = OLD.blueprint_id)
BEGIN
  SELECT RAISE(ABORT, 'a rival record is append-only');
END;

-- ------------------------------------------------------------ outcome patterns
-- PROOF-3 / D-56: a pattern carries the sample behind its result, as a numerator
-- over a denominator with the definition and period they were counted under, so
-- two patterns pool only when those agree. Existing rows have no sample (NULL):
-- they stay findable and are never pooled.
ALTER TABLE outcome_patterns ADD COLUMN numerator INTEGER CHECK (numerator IS NULL OR numerator >= 0);
ALTER TABLE outcome_patterns ADD COLUMN denominator INTEGER CHECK (denominator IS NULL OR denominator > 0);
ALTER TABLE outcome_patterns ADD COLUMN measure_key TEXT NOT NULL DEFAULT '';
ALTER TABLE outcome_patterns ADD COLUMN period TEXT NOT NULL DEFAULT '';
ALTER TABLE outcome_patterns ADD COLUMN sample_note TEXT NOT NULL DEFAULT '';
ALTER TABLE outcome_patterns ADD COLUMN adverse_cases TEXT NOT NULL DEFAULT '';
