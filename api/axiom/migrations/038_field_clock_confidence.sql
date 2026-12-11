-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Schema 38 (W9). The field-recording gaps G3, G6, G7 and G8: a session records the clock
-- time it began and ended (HH:MM, 24 hour, on the session's own date), the first-day
-- record carries the learner's own confidence before the example was opened (0-100), and
-- a usability session names the artifact the participant produced (an export id or a file
-- reference). Every column is nullable: a record written before schema 38 keeps NULL and
-- stays readable as a date-only record. Nothing is rewritten and no row is dropped.
ALTER TABLE field_interviews ADD COLUMN started_clock TEXT CHECK (started_clock IS NULL OR (length(started_clock) = 5 AND started_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(started_clock, 1, 2) < '24'));
ALTER TABLE field_interviews ADD COLUMN ended_clock TEXT CHECK (ended_clock IS NULL OR (length(ended_clock) = 5 AND ended_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(ended_clock, 1, 2) < '24'));

ALTER TABLE field_first_day ADD COLUMN started_clock TEXT CHECK (started_clock IS NULL OR (length(started_clock) = 5 AND started_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(started_clock, 1, 2) < '24'));
ALTER TABLE field_first_day ADD COLUMN ended_clock TEXT CHECK (ended_clock IS NULL OR (length(ended_clock) = 5 AND ended_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(ended_clock, 1, 2) < '24'));
ALTER TABLE field_first_day ADD COLUMN learner_confidence INTEGER CHECK (learner_confidence IS NULL OR learner_confidence BETWEEN 0 AND 100);

ALTER TABLE field_transfer_attempts ADD COLUMN started_clock TEXT CHECK (started_clock IS NULL OR (length(started_clock) = 5 AND started_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(started_clock, 1, 2) < '24'));
ALTER TABLE field_transfer_attempts ADD COLUMN ended_clock TEXT CHECK (ended_clock IS NULL OR (length(ended_clock) = 5 AND ended_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(ended_clock, 1, 2) < '24'));

ALTER TABLE field_use_decisions ADD COLUMN started_clock TEXT CHECK (started_clock IS NULL OR (length(started_clock) = 5 AND started_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(started_clock, 1, 2) < '24'));
ALTER TABLE field_use_decisions ADD COLUMN ended_clock TEXT CHECK (ended_clock IS NULL OR (length(ended_clock) = 5 AND ended_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(ended_clock, 1, 2) < '24'));

ALTER TABLE field_destination_proofs ADD COLUMN started_clock TEXT CHECK (started_clock IS NULL OR (length(started_clock) = 5 AND started_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(started_clock, 1, 2) < '24'));
ALTER TABLE field_destination_proofs ADD COLUMN ended_clock TEXT CHECK (ended_clock IS NULL OR (length(ended_clock) = 5 AND ended_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(ended_clock, 1, 2) < '24'));

ALTER TABLE field_usability_sessions ADD COLUMN started_clock TEXT CHECK (started_clock IS NULL OR (length(started_clock) = 5 AND started_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(started_clock, 1, 2) < '24'));
ALTER TABLE field_usability_sessions ADD COLUMN ended_clock TEXT CHECK (ended_clock IS NULL OR (length(ended_clock) = 5 AND ended_clock GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(ended_clock, 1, 2) < '24'));
ALTER TABLE field_usability_sessions ADD COLUMN artifact_ref TEXT CHECK (artifact_ref IS NULL OR (length(trim(artifact_ref)) > 0 AND length(artifact_ref) <= 300));

-- W9-R2: an import records the decimal places its stored minor units use (a legacy row was scaled by
-- two places whatever its currency, so it keeps 2), and an assessment may state when the answer was
-- given, so a pretest done on paper before the first day is judged by that time, not by when it was typed.
ALTER TABLE imports ADD COLUMN price_exponent INTEGER NOT NULL DEFAULT 2 CHECK (price_exponent BETWEEN 0 AND 3);
ALTER TABLE assessments ADD COLUMN observed_at TEXT CHECK (observed_at IS NULL OR length(observed_at) >= 10);
