-- 002_runs.sql — bounded runs, durable steps, leases and the spending ledger.
--
-- A run pins the read snapshot, its scope and its limits. A step is claimed with
-- an expiring lease and a monotonic fence; a worker that lost its lease cannot
-- publish. Money is reserved before dispatch and reconciled at most once.

CREATE TABLE IF NOT EXISTS runs (
    notebook_id        uuid NOT NULL REFERENCES notebooks(notebook_id) ON DELETE CASCADE,
    run_id             uuid NOT NULL,
    branch_id          uuid NOT NULL,
    owner_id           uuid NOT NULL,
    objective          text NOT NULL CHECK (char_length(objective) BETWEEN 1 AND 4000),
    selected_node_ids  jsonb NOT NULL DEFAULT '[]'::jsonb,
    scope_kind         text NOT NULL DEFAULT 'node'
                       CHECK (scope_kind IN ('node', 'set', 'edge', 'system', 'empty')),
    action             text NOT NULL DEFAULT 'explain',
    user_text          text,
    state              text NOT NULL DEFAULT 'queued'
                       CHECK (state IN ('queued', 'running', 'paused', 'completed',
                                        'cancelled', 'failed')),
    revision           integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
    input_seq          bigint NOT NULL CHECK (input_seq >= 1),
    budget             jsonb NOT NULL,
    stop_reason        text,
    parent_run_id      uuid,
    cancel_generation  integer NOT NULL DEFAULT 0,
    provider           text NOT NULL DEFAULT 'replay',
    model              text,
    skill_version      text NOT NULL DEFAULT 'blueprint.v1',
    reserved_microusd  bigint NOT NULL DEFAULT 0,
    charged_microusd   bigint NOT NULL DEFAULT 0,
    provider_calls     integer NOT NULL DEFAULT 0,
    next_eligible_at   timestamptz NOT NULL DEFAULT now(),
    lease_fence         bigint NOT NULL DEFAULT 0,
    lease_expires_at   timestamptz,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (notebook_id, run_id),
    FOREIGN KEY (notebook_id, branch_id)
        REFERENCES branches (notebook_id, branch_id) ON DELETE CASCADE,
    FOREIGN KEY (notebook_id, parent_run_id)
        REFERENCES runs (notebook_id, run_id)
);
CREATE INDEX IF NOT EXISTS runs_runnable_idx
    ON runs (state, next_eligible_at) WHERE state IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS runs_owner_idx ON runs (owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS run_steps (
    notebook_id      uuid NOT NULL,
    run_id           uuid NOT NULL,
    step_id          uuid NOT NULL,
    ordinal          integer NOT NULL CHECK (ordinal >= 0),
    kind             text NOT NULL,
    status           text NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'running', 'done', 'failed', 'skipped')),
    input_fingerprint text NOT NULL,
    lease_fence      bigint NOT NULL DEFAULT 0,
    lease_expires_at timestamptz,
    output_ref       jsonb,
    attempts         integer NOT NULL DEFAULT 0,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (notebook_id, run_id, step_id),
    FOREIGN KEY (notebook_id, run_id)
        REFERENCES runs (notebook_id, run_id) ON DELETE CASCADE,
    UNIQUE (notebook_id, run_id, ordinal)
);

CREATE TABLE IF NOT EXISTS usage_ledger (
    ledger_id          uuid PRIMARY KEY,
    account_id         uuid NOT NULL,
    notebook_id        uuid NOT NULL,
    run_id             uuid NOT NULL,
    step_id            uuid,
    provider           text NOT NULL,
    provider_request_id text,
    reservation_microusd bigint NOT NULL CHECK (reservation_microusd >= 0),
    charged_microusd   bigint,
    state              text NOT NULL
                       CHECK (state IN ('reserved', 'settled', 'uncertain', 'released')),
    created_at         timestamptz NOT NULL DEFAULT now(),
    settled_at         timestamptz,
    CHECK (charged_microusd IS NULL OR charged_microusd >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS usage_provider_request_idx
    ON usage_ledger (provider, provider_request_id)
    WHERE provider_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS usage_run_idx ON usage_ledger (notebook_id, run_id);

CREATE TABLE IF NOT EXISTS proposals_meta (
    notebook_id     uuid NOT NULL,
    branch_id       uuid NOT NULL,
    proposal_id     uuid NOT NULL,
    run_id          uuid,
    confidence      text NOT NULL DEFAULT 'draft'
                    CHECK (confidence IN ('draft', 'checked', 'disputed')),
    evidence_ids    jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (notebook_id, branch_id, proposal_id),
    FOREIGN KEY (notebook_id, branch_id)
        REFERENCES branches (notebook_id, branch_id) ON DELETE CASCADE
);
