-- 005_object_placements.sql — version containment and outline order.
--
-- `object_heads` holds only the current placement, so a snapshot cut at an
-- earlier sequence had no placement history to read: it reported today's parent
-- and today's outline order, sorted by them, and a fork back-filled placement
-- from the head when the head happened to be old enough. Placement therefore
-- leaked backwards in exactly the two places M3.1 leans on — a historical
-- snapshot and a fork.
--
-- Content was already versioned in `object_versions`; tombstones were not, so a
-- delete followed by its undo was also indistinguishable from "never deleted" at
-- the delete's own sequence. This table versions the rest of the row: the parent,
-- the outline order and the tombstone flag, each stamped with the sequence that
-- wrote it. `branch_state` then derives presence and placement from the newest
-- row at or before the requested sequence, with no special cases.
--
-- Forward-only, and honest about its limit: placement written before this
-- migration was never recorded, so the backfill below pins each object's *live*
-- placement at the sequence its head last changed. Cuts before that sequence fall
-- back to the earliest recorded row (see `projection._placements_at`); they keep
-- today's arrangement rather than inventing one. Every commit after this
-- migration is exact.

CREATE TABLE IF NOT EXISTS object_placements (
    notebook_id   uuid NOT NULL,
    branch_id     uuid NOT NULL,
    object_id     uuid NOT NULL,
    placement_seq bigint NOT NULL CHECK (placement_seq >= 1),
    parent_id     uuid,
    outline_order integer,
    tombstoned    boolean NOT NULL DEFAULT false,
    PRIMARY KEY (notebook_id, branch_id, object_id, placement_seq),
    FOREIGN KEY (notebook_id, branch_id)
        REFERENCES branches (notebook_id, branch_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS object_placements_seq_idx
    ON object_placements (notebook_id, branch_id, placement_seq);

INSERT INTO object_placements
    (notebook_id, branch_id, object_id, placement_seq, parent_id, outline_order,
     tombstoned)
SELECT notebook_id, branch_id, object_id, updated_seq, parent_id, outline_order,
       tombstoned
FROM object_heads
ON CONFLICT (notebook_id, branch_id, object_id, placement_seq) DO UPDATE
   SET parent_id = EXCLUDED.parent_id,
       outline_order = EXCLUDED.outline_order,
       tombstoned = EXCLUDED.tombstoned;
