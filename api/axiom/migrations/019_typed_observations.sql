-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- M6.2: a trial observation carries typed measurements, their denominator and
-- provenance, and a review decision. Corrections are appended with a supersedes
-- link, so the original entry is never erased.
ALTER TABLE trial_observations ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'
  CHECK (status IN ('pending','failure','inconclusive','stopped','corrected','verified','disputed'));
ALTER TABLE trial_observations ADD COLUMN measurements_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(measurements_json));
ALTER TABLE trial_observations ADD COLUMN provenance_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(provenance_json));
ALTER TABLE trial_observations ADD COLUMN recorded_by TEXT;
ALTER TABLE trial_observations ADD COLUMN reviewer TEXT;
ALTER TABLE trial_observations ADD COLUMN reviewed_at TEXT;
ALTER TABLE trial_observations ADD COLUMN review_note TEXT;
ALTER TABLE trial_observations ADD COLUMN supersedes TEXT;
ALTER TABLE trial_observations ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
