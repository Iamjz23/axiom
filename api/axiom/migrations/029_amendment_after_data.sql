-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- R3-2: an amendment to who may approve or stop a trial, who holds its data, or
-- the threshold, baseline or comparison method it is judged by is a different
-- act once an observation or a verdict exists. The server decides that at the
-- moment of the amendment and keeps it on the row, so the mark cannot be lost
-- by a later clock change or by deriving it from timestamps afterwards.

ALTER TABLE trial_amendments
  ADD COLUMN after_data INTEGER NOT NULL DEFAULT 0 CHECK (after_data IN (0, 1));

-- Amendments recorded before this column existed: marked from the timestamps, for
-- the same fields, when an observation or measurement was already on the record.
-- The append-only trigger is lifted for this one statement and put back exactly.
DROP TRIGGER trial_amendments_no_update;

UPDATE trial_amendments SET after_data = 1
WHERE field IN ('approver','stopper','data_custodian','threshold','baseline','comparison_method')
  AND (
    EXISTS (SELECT 1 FROM trial_observations o
            WHERE o.trial_id = trial_amendments.trial_id AND o.recorded_at <= trial_amendments.amended_at)
    OR EXISTS (SELECT 1 FROM trial_measurements m
               WHERE m.trial_id = trial_amendments.trial_id AND m.recorded_at <= trial_amendments.amended_at)
  );

CREATE TRIGGER trial_amendments_no_update BEFORE UPDATE ON trial_amendments
BEGIN
  SELECT RAISE(ABORT, 'trial amendments are append-only');
END;
