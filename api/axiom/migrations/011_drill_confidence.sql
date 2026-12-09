-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Forward migration from schema 10 to schema 11: practice confidence and case key.
--
-- Handbook section 8: "Save confidence and explanation before revealing feedback."
-- An attempt recorded only a score, so a guess and an earned answer were
-- indistinguishable a week later. Confidence is captured BEFORE the feedback is
-- revealed and travel with the attempt, beside the case it belongs to.
--
-- Every column is nullable: an existing attempt keeps its rows and simply has no
-- recorded confidence, which the review reports as unknown rather than guessing.

ALTER TABLE drill_attempts ADD COLUMN confidence TEXT
  CHECK (confidence IN ('guess', 'unsure', 'fairly', 'certain'));
ALTER TABLE drill_attempts ADD COLUMN practice_case_id TEXT;
ALTER TABLE drill_attempts ADD COLUMN explanation TEXT;
