-- 008_retrieval_scope.sql — the two access paths scoped retrieval adds.
--
-- M4.4 filters before ranking, which means the scope predicate runs once per
-- candidate row rather than once per answer. Two of its clauses had no index to
-- run on, and both are per-row correlated subqueries, so an unindexed version is
-- quadratic in the size of the notebook rather than merely slow:
--
--   1. THE BRANCH FILTER. `passages` is notebook-scoped (a source is imported into
--      a notebook, not a branch), so the branch predicate has to ask "does *this*
--      branch cite this passage?" against `claim_evidence`. That table's primary
--      key starts `(notebook_id, branch_id, claim_id, ...)`, so a lookup by
--      `passage_id` cannot use it: PostgreSQL falls back to a sequential scan of
--      the notebook's whole evidence table for every candidate passage. The index
--      below is keyed the other way round — `(notebook_id, passage_id, branch_id)`
--      — so the correlated probe is an index-only scan and the branch filter costs
--      one lookup per candidate instead of one scan per candidate.
--
--   2. THE EDGE ENDPOINTS. Traversal asks "which live edges touch this node?".
--      Edges store their endpoints inside `data` jsonb, and `object_versions` is
--      indexed by `(notebook_id, branch_id, committed_seq)` — a commit-order index,
--      which cannot answer a question about an endpoint. So each traversal level
--      scanned every version of every object in the branch. These two expression
--      indexes make the endpoint probe a real index scan, and they are partial on
--      `object_kind = 'edge'`, because only edges carry endpoints.
--
-- Nothing here changes a wire shape or a stored fact; both are pure access paths,
-- which is why this migration is additive and safe to run against a live notebook.
-- The predicates are unchanged: an index can only make a filtered query faster,
-- never wider, so no scope rule depends on this file.

-- The branch filter's correlated probe.
CREATE INDEX IF NOT EXISTS claim_evidence_passage_idx
    ON claim_evidence (notebook_id, passage_id, branch_id);

-- Traversal's endpoint probe. The cast is part of the expression on purpose: it
-- must match the query's own `((v.data->>'from_node_id')::uuid)` exactly, or
-- PostgreSQL cannot use the index at all. A malformed value would raise here at
-- write time rather than at read time, which is the right place to find it —
-- `ConnectNodes` validates both endpoints as UUIDs before storing the row.
CREATE INDEX IF NOT EXISTS object_versions_edge_from_idx
    ON object_versions (((data->>'from_node_id')::uuid))
    WHERE object_kind = 'edge';
CREATE INDEX IF NOT EXISTS object_versions_edge_to_idx
    ON object_versions (((data->>'to_node_id')::uuid))
    WHERE object_kind = 'edge';

-- A cut is resolved by finding the newest commit recorded at or before it. The
-- existing `object_versions_seq_idx` is ordered by sequence, which is not the
-- question; this one is ordered by the clock the cut is expressed in.
CREATE INDEX IF NOT EXISTS object_versions_recorded_idx
    ON object_versions (notebook_id, recorded_at DESC);
