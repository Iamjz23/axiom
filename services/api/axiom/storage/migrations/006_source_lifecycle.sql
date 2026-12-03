-- 006_source_lifecycle.sql — an explicit lifecycle for an immutable revision.
--
-- 003 modelled one fact about a source revision: `deleted_at`. It could not say
-- "this revision was replaced by revision 2 on that date because the page was
-- corrected", nor "the origin is currently unreachable but the capture is intact",
-- so every reader collapsed those cases into one derived "unavailable" and a
-- re-import of identical bytes could silently return a deleted revision as if it
-- were usable.
--
-- Three facts are now recorded separately, each with one home:
--
--   * `lifecycle` — the state of a revision that still exists:
--       'active'       nothing has happened to it,
--       'superseded'   a later revision of the same source exists (see below),
--       'unavailable'  the original cannot currently be reached; the capture may
--                      still be read for an old claim, but it must be re-verified
--                      before it is cited again.
--   * `superseded_by` — which later revision replaced it. The successor is a fact,
--     not `max(source_revision)` inferred at read time, and a partial unique rule
--     below keeps it consistent with `lifecycle`.
--   * `deleted_at` — unchanged tombstone; the one home for "removed on purpose".
--     `status` is generated from the two so the four states (active, superseded,
--     unavailable, deleted) are never derived differently in two places, and a
--     writer that only sets `deleted_at` (an archive import) cannot disagree.
--
-- Forward-only and idempotent: existing revisions are backfilled from what the
-- data already proves (a later revision exists, or a tombstone is set).

ALTER TABLE source_versions
    ADD COLUMN IF NOT EXISTS lifecycle text NOT NULL DEFAULT 'active',
    ADD COLUMN IF NOT EXISTS lifecycle_reason text,
    ADD COLUMN IF NOT EXISTS lifecycle_changed_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS superseded_by integer;

-- A later revision that already existed when this migration ran supersedes the
-- earlier one by definition; record it as a fact rather than an inference. Only
-- rows still `active` are upgraded: an `unavailable` or tombstoned revision keeps
-- its own, stronger fact.
UPDATE source_versions v
   SET lifecycle = 'superseded',
       superseded_by = later.successor,
       lifecycle_reason = coalesce(v.lifecycle_reason,
                                   'a later revision already existed'),
       lifecycle_changed_at = coalesce(v.lifecycle_changed_at, now())
  FROM (
      SELECT notebook_id, source_id, source_revision,
             lead(source_revision) OVER (
                 PARTITION BY notebook_id, source_id ORDER BY source_revision
             ) AS successor
        FROM source_versions
  ) AS later
 WHERE v.notebook_id = later.notebook_id
   AND v.source_id = later.source_id
   AND v.source_revision = later.source_revision
   AND later.successor IS NOT NULL
   AND v.deleted_at IS NULL
   AND v.lifecycle = 'active';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'source_versions_lifecycle_allowed') THEN
        ALTER TABLE source_versions
            ADD CONSTRAINT source_versions_lifecycle_allowed
                CHECK (lifecycle IN ('active', 'superseded', 'unavailable')),
            -- A successor is always a later revision of the same source.
            ADD CONSTRAINT source_versions_superseded_is_later
                CHECK (superseded_by IS NULL OR superseded_by > source_revision),
            -- "active" means no successor; anything named as superseded has one.
            ADD CONSTRAINT source_versions_active_has_no_successor
                CHECK (superseded_by IS NULL OR lifecycle <> 'active'),
            ADD CONSTRAINT source_versions_superseded_names_successor
                CHECK (lifecycle <> 'superseded' OR superseded_by IS NOT NULL),
            ADD CONSTRAINT source_versions_superseded_fkey
                FOREIGN KEY (notebook_id, source_id, superseded_by)
                REFERENCES source_versions (notebook_id, source_id, source_revision)
                -- Deferred: an archive restores revisions oldest-first, so revision 1
                -- legitimately names revision 2 before that row exists in the same
                -- transaction. Checking at COMMIT keeps the fact honest without
                -- forcing every writer to insert successors out of order.
                DEFERRABLE INITIALLY DEFERRED;
    END IF;
END
$$;

-- The four states a reader may see, in one place. `deleted` wins over the stored
-- lifecycle because deliberate removal is the strongest fact about a revision.
ALTER TABLE source_versions
    ADD COLUMN IF NOT EXISTS status text
    GENERATED ALWAYS AS (
        CASE WHEN deleted_at IS NOT NULL THEN 'deleted' ELSE lifecycle END
    ) STORED;
