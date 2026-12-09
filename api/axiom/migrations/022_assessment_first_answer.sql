-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- M7.1: amending an assessment keeps the first answer and score, so a return
-- visit cannot silently rewrite what the learner first said.
ALTER TABLE assessments ADD COLUMN first_answer TEXT;
ALTER TABLE assessments ADD COLUMN first_score INTEGER;

-- M6.3: the index now covers the cohort and scale a lookup filters on.
CREATE INDEX outcome_patterns_by_cohort_scale ON outcome_patterns(cohort, scale);
