-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- W6b / M5.2 / D-41 (schema 34): the durable failure-seeking loop.
--
-- A run is frozen against ONE baseline: the snapshot and digest recorded here are
-- what every round replayed against, never the branch's live graph. The baseline
-- identity (baseline_run_id) is the caller's name for that frozen run; the digest
-- is computed by the server from the stored bytes, so a caller cannot claim one.
--
-- loop_proposals is the settlement ledger. A proposal is charged at most once:
-- the charged column moves 0 -> 1 exactly once (the trigger refuses the reverse),
-- a settled row is never rewritten into a different verdict, and the semantic
-- fingerprint is unique inside a run, so a duplicate candidate cannot be replayed.
CREATE TABLE loop_runs (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  -- The caller's name for the frozen baseline it ran against (a decision run id,
  -- a branch@revision, or a run token); the digest, not this string, is identity.
  baseline_run_id TEXT NOT NULL CHECK (length(trim(baseline_run_id)) > 0),
  baseline_digest TEXT NOT NULL CHECK (
    length(baseline_digest) = 64 AND baseline_digest NOT GLOB '*[^a-f0-9]*'),
  -- The frozen baseline itself: nodes, edges, case set and engine version as they
  -- were when the run started. A later save of the branch does not touch it.
  baseline_json TEXT NOT NULL CHECK (
    json_valid(baseline_json) AND json_type(baseline_json) = 'object'),
  objective TEXT NOT NULL CHECK (length(trim(objective)) > 0),
  -- The loop's own policy (what counts as a hard failure, a domination and a
  -- stop). A run is only comparable with a run under the same policy version.
  policy_version TEXT NOT NULL CHECK (length(trim(policy_version)) > 0),
  max_proposals INTEGER NOT NULL CHECK (max_proposals BETWEEN 1 AND 100),
  max_rounds INTEGER NOT NULL CHECK (max_rounds BETWEEN 1 AND 100),
  budget_json TEXT NOT NULL CHECK (
    json_valid(budget_json) AND json_type(budget_json) = 'object'),
  status TEXT NOT NULL CHECK (status IN (
    'running','paused','stopped','done','no_acceptable_redesign')),
  -- The highest round that has been settled; a run starts at 0 and every advance
  -- names the round it writes.
  rounds INTEGER NOT NULL DEFAULT 0 CHECK (rounds >= 0),
  -- The proposal the current revised candidate answers (set by the latest round).
  parent_proposal_id TEXT,
  -- The semantic identity of the latest round: the same candidates in another
  -- order are the same round, and the fingerprint is what a duplicate is measured
  -- against before anything is replayed.
  semantic_fingerprint TEXT NOT NULL CHECK (length(trim(semantic_fingerprint)) > 0),
  counterexamples_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(counterexamples_json) AND json_type(counterexamples_json) = 'array'),
  new_costs_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(new_costs_json) AND json_type(new_costs_json) = 'array'),
  unresolved_evidence_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(unresolved_evidence_json) AND json_type(unresolved_evidence_json) = 'array'),
  stopping_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (blueprint_id, id),
  -- A loop runs inside one notebook branch. nodelete cascade: a deleted branch
  -- takes its runs with it, as every other branch-scoped record does.
  FOREIGN KEY (blueprint_id, branch_id) REFERENCES branches(blueprint_id, id)
    ON DELETE CASCADE
) STRICT;

CREATE INDEX loop_runs_by_blueprint ON loop_runs(blueprint_id, created_at);

-- One settled candidate. round is the round it was proposed in; parent_proposal_id
-- is the earlier proposal it revises, and addresses names the failure it answers —
-- a revision without a failure to answer is not a revision.
CREATE TABLE loop_proposals (
  -- The proposal id is the loop's own name for a candidate and is deterministic,
  -- so it is only unique INSIDE a run. The run scopes the primary key.
  id TEXT NOT NULL,
  loop_run_id TEXT NOT NULL REFERENCES loop_runs(id) ON DELETE CASCADE,
  round INTEGER NOT NULL CHECK (round BETWEEN 1 AND 100),
  parent_proposal_id TEXT,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  semantic_fingerprint TEXT NOT NULL CHECK (length(trim(semantic_fingerprint)) > 0),
  addresses TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'pending','accepted','rejected','dominated','unresolved',
    'blocked_pending_evidence')),
  reason TEXT NOT NULL DEFAULT '',
  hard_failure TEXT,
  blocked_on_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(blocked_on_json) AND json_type(blocked_on_json) = 'array'),
  counterexamples_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(counterexamples_json) AND json_type(counterexamples_json) = 'array'),
  new_costs_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(new_costs_json) AND json_type(new_costs_json) = 'array'),
  metrics_json TEXT CHECK (metrics_json IS NULL OR json_valid(metrics_json)),
  -- The replay this settlement charged, in minutes of the run's budget. Zero when
  -- the candidate was blocked, inapplicable or never replayed.
  cost_minutes REAL NOT NULL DEFAULT 0 CHECK (cost_minutes >= 0),
  charged INTEGER NOT NULL DEFAULT 0 CHECK (charged IN (0, 1)),
  settled_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (loop_run_id, id),
  -- A duplicate candidate is one row: proposing it again cannot replay it.
  UNIQUE (loop_run_id, semantic_fingerprint),
  CHECK (parent_proposal_id IS NULL OR parent_proposal_id <> id),
  -- Both or neither: a revision names the failure it answers.
  CHECK ((parent_proposal_id IS NULL) = (addresses IS NULL)),
  FOREIGN KEY (loop_run_id, parent_proposal_id)
    REFERENCES loop_proposals(loop_run_id, id) DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE INDEX loop_proposals_by_run ON loop_proposals(loop_run_id, round);

-- The frozen baseline is the run's identity: its digest, its slot and its
-- objective never move. Identifier and policy columns are immutable too, so a run
-- cannot be repointed at another notebook after the fact.
CREATE TRIGGER loop_runs_frozen_identity
BEFORE UPDATE OF id, blueprint_id, branch_id, baseline_run_id, baseline_digest,
  baseline_json, objective, policy_version, max_proposals, max_rounds, budget_json,
  created_at ON loop_runs
WHEN NEW.id IS NOT OLD.id
  OR NEW.blueprint_id IS NOT OLD.blueprint_id
  OR NEW.branch_id IS NOT OLD.branch_id
  OR NEW.baseline_run_id IS NOT OLD.baseline_run_id
  OR NEW.baseline_digest IS NOT OLD.baseline_digest
  OR NEW.baseline_json IS NOT OLD.baseline_json
  OR NEW.objective IS NOT OLD.objective
  OR NEW.policy_version IS NOT OLD.policy_version
  OR NEW.max_proposals IS NOT OLD.max_proposals
  OR NEW.max_rounds IS NOT OLD.max_rounds
  OR NEW.budget_json IS NOT OLD.budget_json
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'a loop run replays against the baseline it recorded');
END;

-- A stopped or finished run is not restarted: it is a record, not a draft.
CREATE TRIGGER loop_runs_terminal_status
BEFORE UPDATE OF status ON loop_runs
WHEN OLD.status IN ('stopped','done','no_acceptable_redesign') AND NEW.status = 'running'
BEGIN
  SELECT RAISE(ABORT, 'a finished loop run is not restarted; create a new run');
END;

-- A settled replay is never uncharged and never rewritten to another verdict.
CREATE TRIGGER loop_proposals_settled_once
BEFORE UPDATE ON loop_proposals
WHEN OLD.charged = 1
  AND (NEW.charged = 0 OR NEW.status = 'pending' OR NEW.status <> OLD.status)
BEGIN
  SELECT RAISE(ABORT, 'a settled proposal is not replayed or re-decided');
END;

CREATE TRIGGER loop_proposals_no_delete BEFORE DELETE ON loop_proposals
WHEN EXISTS (SELECT 1 FROM loop_runs WHERE id = OLD.loop_run_id)
BEGIN
  SELECT RAISE(ABORT, 'a loop run keeps its settlement history');
END;

CREATE TRIGGER loop_proposals_round_matches_run BEFORE INSERT ON loop_proposals
WHEN NEW.round > (SELECT max_rounds FROM loop_runs WHERE id = NEW.loop_run_id)
BEGIN
  SELECT RAISE(ABORT, 'a proposal round stays inside the run''s maximum rounds');
END;
