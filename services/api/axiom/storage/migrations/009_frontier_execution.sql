-- 009_frontier_execution.sql — what it takes to run a frontier QUESTION, and
-- to stop honestly.
--
-- M5.2 keeps questions in memory: a `Frontier` is a list of admitted items, and
-- its queue is a view. That is enough to decide what is worth asking. It is not
-- enough to *execute* one, because execution has the three properties a list
-- cannot carry:
--
--   1. ONE OWNER. Two workers must not start the same question, and a cancelled
--      question must not be resurrected by a reply that arrives late. That is a
--      durable row with a fence, not a Python object.
--   2. IDENTITY OVER TIME. "The same evidence again" and "a changed essential
--      input" have opposite consequences — the first must be inert, the second
--      must reopen the question — and telling them apart needs a fingerprint of
--      the *inputs*, stored beside the question it was computed from.
--   3. AN EXPLICIT STOP. A trace that says "stopped" is not a trace. The stop
--      reason and the question still open are columns, not prose in a log line.
--
-- Three tables, and each is one of those three things.
--
-- `frontier_questions` is the question's durable row. Its `state` is the seven
-- M5.2 states collapsed to the five an executor needs; the M5.2 state (and its
-- reason) travels unchanged inside `payload`, so nothing about *why a question
-- was admitted as active* is lost by executing it. `essential_fingerprint` is
-- the essence of the inputs the question depends on; `essential_revision` is
-- bumped only when that essence changes, which is what makes "reopen" a
-- decision rather than a heisenbug.
--
-- `frontier_evidence` is the record of each piece of evidence the frontier has
-- already seen, keyed by the caller's stable id and carrying the fingerprint of
-- the *essential inputs* that evidence carries. The first arrival is `novel`;
-- every later arrival with the same essence is `duplicate` and changes nothing;
-- an arrival whose essence differs is `changed` and reopens the question. The
-- distinct verdicts are stored, not inferred at read time, because "we saw this
-- before" is a fact about a moment.
--
-- `frontier_trace` is the stop record. Every policy decision writes one row,
-- with the mode, the decision, the score breakdown that produced it, the stop
-- reason when there is one, and the question still open. A dispatch writes a
-- trace too (with a null stop_reason) so the record of a run is not only its
-- ending.
--
-- Nothing here duplicates a fence. The question's *execution* is an ordinary
-- run: `run_id`, `lease_fence` and `lease_expires_at` below point at
-- `runs`/`usage_ledger`, and the write door is `leases.assert_writable`, which
-- already checks the run's fence, cancel generation and reservation. This
-- migration adds the question-level row that says which run is the current one,
-- not a second lease mechanism.

CREATE TABLE IF NOT EXISTS frontier_questions (
    notebook_id         uuid NOT NULL REFERENCES notebooks(notebook_id) ON DELETE CASCADE,
    branch_id           uuid NOT NULL,
    frontier_id         text NOT NULL,
    question            text NOT NULL CHECK (char_length(question) BETWEEN 12 AND 4000),
    -- The full M5.2 item payload: target, decision, rivals, evidence needs,
    -- effort, pins and the admitted state with its reason. Stored whole so a
    -- replayed ranking reads the same record the admission decided on.
    payload             jsonb NOT NULL,
    -- Where the question stands as an execution unit. `inbox` is the state the
    -- ticket calls "unresolvable": open in principle, blocked in practice.
    state               text NOT NULL DEFAULT 'open'
                        CHECK (state IN ('open', 'dispatched', 'answered',
                                         'inbox', 'cancelled')),
    state_reason        text NOT NULL,
    inbox_reason        text,
    inbox_detail        jsonb,
    -- The declared relevance and the inputs it was declared against, kept so a
    -- ranking can be reproduced after a restart without the caller re-declaring.
    declaration         jsonb NOT NULL,
    -- sha256 over the canonical essential inputs. Only a change here reopens.
    essential_fingerprint text NOT NULL,
    essential_revision  integer NOT NULL DEFAULT 1 CHECK (essential_revision >= 1),
    essential_inputs    jsonb NOT NULL,
    dispatch_count      integer NOT NULL DEFAULT 0 CHECK (dispatch_count >= 0),
    run_id              uuid,
    charged_microusd    bigint NOT NULL DEFAULT 0,
    checkpoint_version  integer NOT NULL DEFAULT 0 CHECK (checkpoint_version >= 0),
    checkpoint_phase    text,
    lease_fence         bigint NOT NULL DEFAULT 0,
    lease_expires_at    timestamptz,
    answered_at         timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (notebook_id, frontier_id),
    FOREIGN KEY (notebook_id, branch_id)
        REFERENCES branches (notebook_id, branch_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS frontier_questions_state_idx
    ON frontier_questions (notebook_id, state, updated_at DESC);

CREATE TABLE IF NOT EXISTS frontier_evidence (
    notebook_id        uuid NOT NULL REFERENCES notebooks(notebook_id) ON DELETE CASCADE,
    evidence_id        text NOT NULL,
    frontier_id        text,
    -- The essence of this evidence's *essential inputs*, not of its presentation.
    essential_fingerprint text NOT NULL,
    essential_inputs   jsonb NOT NULL,
    -- novel | duplicate | changed. A verdict is recorded with the observation
    -- that produced it, and `detail` is the sentence a reader gets.
    verdict            text NOT NULL CHECK (verdict IN ('novel', 'duplicate', 'changed')),
    detail             text NOT NULL,
    created_at         timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (notebook_id, evidence_id)
);
CREATE INDEX IF NOT EXISTS frontier_evidence_fingerprint_idx
    ON frontier_evidence (notebook_id, essential_fingerprint);

CREATE TABLE IF NOT EXISTS frontier_trace (
    notebook_id        uuid NOT NULL REFERENCES notebooks(notebook_id) ON DELETE CASCADE,
    trace_id           uuid NOT NULL,
    frontier_id        text,
    run_id             uuid,
    mode               text NOT NULL
                       CHECK (mode IN ('manual', 'collaborative', 'bounded_autonomous')),
    decision           text NOT NULL CHECK (decision IN ('hold', 'propose', 'dispatch', 'stop')),
    -- Null only when the decision was to dispatch: a dispatch is not a stop, and
    -- pretending it has a stop reason is how "stopped" becomes meaningless.
    stop_reason        text,
    -- The question still open when the runner stopped. For a stop with a
    -- dispatchable question this is that question; for a stop with nothing left
    -- it is null, and the check constraint says a stop must carry it either way.
    remaining_question text,
    explanation        text,
    score              double precision,
    detail             jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at         timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (notebook_id, trace_id),
    CHECK (decision <> 'stop' OR stop_reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS frontier_trace_recent_idx
    ON frontier_trace (notebook_id, created_at DESC);
