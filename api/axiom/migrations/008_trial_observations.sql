-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Forward migration from schema 7 to schema 8: the trial observation history.
--
-- Handbook section 4: "Preserve withdrawals/corrections as dated records" and
-- "Preserve forecast, actuals, deviations and limits." A trial keeps one current
-- observation for the receipt, and every amendment is appended here with its date
-- and the verdict it carried at that moment.

CREATE TABLE trial_observations (
  id TEXT PRIMARY KEY,
  trial_id TEXT NOT NULL REFERENCES trials(id) ON DELETE CASCADE,
  observed TEXT,
  operator_verdict TEXT NOT NULL DEFAULT 'pending'
    CHECK (operator_verdict IN ('pending','retain','revise','retire')),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE INDEX trial_observations_by_trial ON trial_observations(trial_id, recorded_at);
