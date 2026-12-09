-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Forward migration from schema 4 to schema 5: a frozen run keeps the inputs it
-- was evaluated on. Capturing `branch_id + rev` identifies the original input but
-- cannot reproduce an overwritten graph (handbook 4, "Snapshot, event and decision
-- are different storage jobs"), so the canonical snapshots and the fingerprint are
-- written once, when the comparison is frozen.
--
-- The columns stay nullable: a run written by schema 3 or 4 has no snapshot, and
-- unknown lineage for an old record is reported rather than invented.

ALTER TABLE decision_runs ADD COLUMN baseline_snapshot_json TEXT;
ALTER TABLE decision_runs ADD COLUMN candidate_snapshot_json TEXT;
ALTER TABLE decision_runs ADD COLUMN contract_json TEXT;
ALTER TABLE decision_runs ADD COLUMN evidence_manifest_json TEXT;
ALTER TABLE decision_runs ADD COLUMN case_set_json TEXT;
ALTER TABLE decision_runs ADD COLUMN input_fingerprint TEXT;
ALTER TABLE decision_runs ADD COLUMN policy_version TEXT;

CREATE INDEX decision_runs_by_fingerprint ON decision_runs(blueprint_id, input_fingerprint);
