-- 004_runs_created_seq.sql — pin the sequence at which a run became visible.
--
-- A snapshot cut at sequence S must not contain a run admitted after S. The
-- run's own `run_updated` event names the sequence it became visible at, but an
-- event can be pruned by retention; storing that sequence on the row keeps the
-- answer stable and makes pruning unable to erase a run from every snapshot.

ALTER TABLE runs ADD COLUMN IF NOT EXISTS created_seq bigint;

UPDATE runs r
   SET created_seq = coalesce(
       (SELECT min(e.seq) FROM notebook_events e
         WHERE e.notebook_id = r.notebook_id AND e.run_id = r.run_id),
       r.input_seq + 1)
 WHERE r.created_seq IS NULL;

CREATE INDEX IF NOT EXISTS runs_created_seq_idx ON runs (notebook_id, created_seq);
