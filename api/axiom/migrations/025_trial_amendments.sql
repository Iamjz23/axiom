-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- M6.1 / D-43: a live trial's preregistration is frozen in place. A correction is
-- an appended, dated, reasoned amendment that keeps the original value, and the
-- observation history becomes physically append-only.

CREATE TABLE trial_amendments (
  id TEXT PRIMARY KEY,
  trial_id TEXT NOT NULL REFERENCES trials(id) ON DELETE CASCADE,
  field TEXT NOT NULL CHECK (field IN (
    'threshold','baseline','comparison_method','schedule','data_custodian',
    'shifted_burden','next_review','approver','stopper','period',
    'exception_handling','rollback')),
  previous_value TEXT,
  new_value TEXT NOT NULL CHECK (length(trim(new_value)) > 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  amended_by TEXT,
  amended_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE INDEX trial_amendments_by_trial ON trial_amendments(trial_id, amended_at);

-- Rows are never rewritten. A delete is refused unless the whole trial is being
-- removed (the cascade runs after the parent row is gone).
CREATE TRIGGER trial_observations_no_update BEFORE UPDATE ON trial_observations
BEGIN
  SELECT RAISE(ABORT, 'trial observations are append-only; record a correction');
END;

CREATE TRIGGER trial_observations_no_delete BEFORE DELETE ON trial_observations
WHEN EXISTS (SELECT 1 FROM trials WHERE id = OLD.trial_id)
BEGIN
  SELECT RAISE(ABORT, 'trial observations are append-only; record a correction');
END;

CREATE TRIGGER trial_amendments_no_update BEFORE UPDATE ON trial_amendments
BEGIN
  SELECT RAISE(ABORT, 'trial amendments are append-only');
END;

CREATE TRIGGER trial_amendments_no_delete BEFORE DELETE ON trial_amendments
WHEN EXISTS (SELECT 1 FROM trials WHERE id = OLD.trial_id)
BEGIN
  SELECT RAISE(ABORT, 'trial amendments are append-only');
END;
