-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- R4-3: migration 029 backfilled `after_data` by comparing two timestamp columns
-- written in two formats: the app writes `YYYY-MM-DDTHH:MM:SSZ`, a column default
-- writes `YYYY-MM-DDTHH:MM:SS.fffZ`. Compared as strings, an observation and an
-- amendment in the same second order by the separator ('.' sorts before 'Z'), so
-- the backfill could miss an amendment that followed data in that second.
--
-- 029 is not edited (a database may already have applied it). This migration
-- recomputes the mark from the normalized instant, the first 19 characters, and
-- only ever RAISES it: a value set by the server at the moment of an amendment
-- (R3-2) is never cleared by a comparison of two clocks. The append-only trigger
-- is lifted for this one statement and put back exactly as 029 does.
DROP TRIGGER trial_amendments_no_update;

UPDATE trial_amendments SET after_data = 1
WHERE after_data = 0
  AND field IN ('approver','stopper','data_custodian','threshold','baseline','comparison_method')
  AND (
    EXISTS (SELECT 1 FROM trial_observations o
            WHERE o.trial_id = trial_amendments.trial_id
              AND substr(o.recorded_at, 1, 19) <= substr(trial_amendments.amended_at, 1, 19))
    OR EXISTS (SELECT 1 FROM trial_measurements m
               WHERE m.trial_id = trial_amendments.trial_id
                 AND substr(m.recorded_at, 1, 19) <= substr(trial_amendments.amended_at, 1, 19))
  );

CREATE TRIGGER trial_amendments_no_update BEFORE UPDATE ON trial_amendments
BEGIN
  SELECT RAISE(ABORT, 'trial amendments are append-only');
END;

-- R5-1: a trace event named the line it came from by counting RECORDS, so after a
-- quoted field that spans lines every locator pointed at the wrong line. The
-- physical line range and the record ordinal are now stored apart from the
-- human-readable `row_locator`. Events written before this column stay NULL; the
-- reader falls back to the locator text for them and says the line is a record
-- count when the file has a multi-line field.
ALTER TABLE case_events ADD COLUMN line_start INTEGER CHECK (line_start IS NULL OR line_start >= 1);
ALTER TABLE case_events ADD COLUMN line_end INTEGER CHECK (line_end IS NULL OR line_end >= 1);
ALTER TABLE case_events ADD COLUMN record_ordinal INTEGER CHECK (record_ordinal IS NULL OR record_ordinal >= 1);
