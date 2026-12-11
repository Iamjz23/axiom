-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- M1.3: a run records how it was verified, and an identical retry can return
-- the recorded run instead of writing a second one.
--
-- historical_unverified: the caller's output was stored against the snapshots it
-- submitted, but no local replay has confirmed the arithmetic.
-- verified: a pinned local runner recomputed the same output from the stored
-- snapshots and the digests matched.
-- mismatch: the replay ran and disagreed. The run stays inspectable and can
-- never carry a verified label.

ALTER TABLE decision_runs ADD COLUMN verification_status TEXT NOT NULL
  DEFAULT 'historical_unverified'
  CHECK (verification_status IN ('verified', 'historical_unverified', 'mismatch'));
ALTER TABLE decision_runs ADD COLUMN verification_json TEXT;
ALTER TABLE decision_runs ADD COLUMN request_key TEXT;

-- A client retry with the same key returns the recorded run. The index is
-- partial because older rows have no key.
CREATE UNIQUE INDEX decision_runs_request_key
  ON decision_runs(blueprint_id, request_key) WHERE request_key IS NOT NULL;
